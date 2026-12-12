import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  linkSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgyAccountView,
  AgyQuotaBucket,
  HostStatus,
  PendingAuthView,
} from "../contract.js";

export interface StoredAgyAccount {
  id: string;
  label: string;
  enabled: boolean;
  useSystemHome: boolean;
  status: "signed_in" | "signed_out" | "unknown";
  email: string | null;
  lastUsedAt: string | null;
  lastCheckedAt: string | null;
  quotaExhaustedUntil: string | null;
  quotaError: string | null;
  quotas: AgyQuotaBucket[];
}

export interface StoredAgyPoolState {
  version: 1;
  initialized: boolean;
  cursor: number;
  accounts: StoredAgyAccount[];
  threadAccounts: Record<string, string>;
  sessionAccounts: Record<string, string>;
}

export interface PoolRequestContext {
  method?: string;
  threadId?: string;
  providerThreadId?: string;
  sourceProviderThreadId?: string;
}

export interface AgyAcpPermissionCli {
  full?: string[];
  workspaceWrite?: string[];
  insertAfterArgs?: number;
}

export interface AgyAcpLaunchSpec {
  displayName?: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  permissionCli?: AgyAcpPermissionCli;
  [key: string]: unknown;
}

export interface AgyAccountPoolOptions {
  poolDir?: string;
  homeDir?: string;
  findAgyBinary?: () => string | null;
  findWrapperBinary?: () => string | null;
  now?: () => string;
  platform?: NodeJS.Platform;
}

const MAX_THREAD_BINDINGS = 2000;
const LOGIN_SESSION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

export const QUOTA_ERROR_PATTERN =
  /resource_exhausted|quota exceeded|usage quota|rate limit|rate limited|too many requests|limit reached|five hour limit|weekly limit|\b429\b/i;

export function defaultPoolDir(homeDir: string = os.homedir()): string {
  const override = process.env.BB_AGY_POOL_DIR?.trim();
  return override || path.join(homeDir, ".agy-pool");
}

export function accountSlotDir(poolDir: string, accountId: string): string {
  return path.join(poolDir, "accounts", accountId);
}

export function accountShadowHomeDir(poolDir: string, accountId: string): string {
  return path.join(accountSlotDir(poolDir, accountId), "home");
}

export function accountKeychainPath(poolDir: string, accountId: string): string {
  return path.join(
    accountShadowHomeDir(poolDir, accountId),
    "Library",
    "Keychains",
    "login.keychain-db",
  );
}

export function isAgyQuotaError(errorLike: unknown): boolean {
  if (!errorLike) return false;
  if (typeof errorLike === "string") return QUOTA_ERROR_PATTERN.test(errorLike);
  if (typeof errorLike === "object") {
    const err = errorLike as { code?: unknown; message?: unknown; data?: unknown };
    if (err.code === 429 || err.code === -32011) return true;
    const text = `${typeof err.message === "string" ? err.message : ""} ${JSON.stringify(err.data ?? {})}`;
    return QUOTA_ERROR_PATTERN.test(text);
  }
  return false;
}

export function isAccountQuotaExhausted(
  account: Pick<StoredAgyAccount, "quotaExhaustedUntil">,
  nowMs: number = Date.now(),
): boolean {
  if (!account.quotaExhaustedUntil) return false;
  const untilMs = Date.parse(account.quotaExhaustedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

/**
 * The pool only serves Gemini models, so when `agy usage` reports a Gemini
 * group, only that group decides whether an account is usable. Without one,
 * every reported group counts.
 */
export function primaryQuotaBuckets(quotas: AgyQuotaBucket[]): AgyQuotaBucket[] {
  if (!Array.isArray(quotas)) return [];
  const gemini = quotas.filter((q) => /gemini/i.test(q.group));
  return gemini.length > 0 ? gemini : quotas;
}

export function hasZeroPrimaryQuota(quotas: AgyQuotaBucket[]): boolean {
  const primary = primaryQuotaBuckets(quotas);
  if (primary.length === 0) return false;
  // Exhausted when every primary group has at least one window at 0%
  const byGroup = new Map<string, number>();
  for (const q of primary) {
    const prev = byGroup.get(q.group);
    byGroup.set(q.group, prev === undefined ? q.remainingPct : Math.min(prev, q.remainingPct));
  }
  const mins = [...byGroup.values()];
  return mins.length > 0 && mins.every((pct) => pct <= 0);
}

export function parseAgyUsageOutput(text: string): AgyQuotaBucket[] {
  const buckets: AgyQuotaBucket[] = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split("\t").map((c) => c.trim());
    if (cols.length < 3) continue;
    const pctMatch = cols[2]?.match(/(\d+)\s*%/);
    if (!pctMatch) continue;
    const pct = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const rawReset = cols[3] ?? "";
    const resetsAt =
      rawReset && !rawReset.startsWith("1970-01-01") && Number.isFinite(Date.parse(rawReset))
        ? rawReset
        : null;
    buckets.push({
      group: cols[0] || "Models",
      window: cols[1] || "Limit",
      remainingPct: pct,
      resetsAt,
    });
  }
  return buckets;
}

export function findAgyCommand(homeDir: string = os.homedir()): string | null {
  const dirs = [
    path.join(homeDir, ".local", "bin"),
    // Windows: the official installer puts agy.exe into %LOCALAPPDATA%\agy\bin
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "agy", "bin")] : []),
    path.join(homeDir, "AppData", "Local", "agy", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
  ];
  const exe = process.platform === "win32" ? "agy.exe" : "agy";
  for (const dir of dirs) {
    const candidate = path.join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function findAgyWrapperCommand(homeDir: string = os.homedir()): string | null {
  const dirs = [
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".local", "opt", "agy-acp-server"),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
  ];
  const exe = process.platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par";
  for (const dir of dirs) {
    const candidate = path.join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** File agy writes its sign-in to when it keeps tokens in a file (Linux, and Windows with file storage forced). */
export const AGY_TOKEN_FILE = "antigravity-oauth-token";

/** Makes agy keep the sign-in in a file under HOME instead of the OS keyring (Windows Credential Manager is per user, not per HOME). */
export const AGY_FORCE_FILE_TOKEN_ENV = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";

function pathExists(linkPath: string): boolean {
  try {
    lstatSync(linkPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Links `linkPath` to `target`. Windows does not let normal users create
 * symlinks, so there directories become junctions and files become hard links.
 */
function safeLink(target: string, linkPath: string, platform: NodeJS.Platform = process.platform): void {
  try {
    if (pathExists(linkPath)) return;
    if (platform !== "win32") {
      symlinkSync(target, linkPath);
      return;
    }
    if (statSync(target).isDirectory()) symlinkSync(target, linkPath, "junction");
    else linkSync(target, linkPath);
  } catch {}
}

function linkAllExcept(
  realDir: string,
  slotDir: string,
  skip: (entry: string) => boolean,
  platform: NodeJS.Platform,
): void {
  try {
    for (const entry of readdirSync(realDir)) {
      if (skip(entry)) continue;
      safeLink(path.join(realDir, entry), path.join(slotDir, entry), platform);
    }
  } catch {}
}

/**
 * Turns a link left by an older layout into a real directory so it can hold
 * per-account files. Only the link itself is removed, never its target.
 */
function ensureRealDir(dir: string): void {
  try {
    if (lstatSync(dir).isSymbolicLink()) unlinkLink(dir);
  } catch {}
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function unlinkLink(linkPath: string): void {
  try {
    unlinkSync(linkPath);
  } catch {
    rmdirSync(linkPath);
  }
}

/**
 * Shared `.gemini` for a slot that keeps its sign-in in a file: every entry
 * links to the real `~/.gemini` (skills, MCP, plugins, conversations, history)
 * except `antigravity-cli/antigravity-oauth-token`, which stays per account.
 */
function ensureSlotGemini(realHome: string, slotHome: string, platform: NodeJS.Platform): void {
  const realGemini = path.join(realHome, ".gemini");
  const realCli = path.join(realGemini, "antigravity-cli");
  // Create the shared folders first, so agy never makes slot-only copies of them.
  mkdirSync(path.join(realCli, "conversations"), { recursive: true });
  const slotGemini = path.join(slotHome, ".gemini");
  const slotCli = path.join(slotGemini, "antigravity-cli");
  ensureRealDir(slotGemini);
  linkAllExcept(realGemini, slotGemini, (entry) => entry === "antigravity-cli", platform);
  ensureRealDir(slotCli);
  linkAllExcept(realCli, slotCli, (entry) => entry === AGY_TOKEN_FILE, platform);
}

/**
 * Environment that points agy at an isolated slot. macOS needs only HOME
 * (the slot has its own keychain). Elsewhere agy keeps the sign-in in a file
 * under HOME, and on Windows it resolves the home folder from USERPROFILE and
 * the app folders from APPDATA / LOCALAPPDATA.
 */
export function slotEnvOverrides(
  slotHome: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  if (platform === "darwin") return {};
  const env: Record<string, string> = { [AGY_FORCE_FILE_TOKEN_ENV]: "1" };
  if (platform === "win32") {
    env.USERPROFILE = slotHome;
    env.APPDATA = path.join(slotHome, "AppData", "Roaming");
    env.LOCALAPPDATA = path.join(slotHome, "AppData", "Local");
  } else {
    env.XDG_CONFIG_HOME = path.join(slotHome, ".config");
    env.XDG_DATA_HOME = path.join(slotHome, ".local", "share");
  }
  return env;
}

/** Variables slotEnvOverrides() may set; their host values travel to the failover shim in BB_AGY_REAL_ENV. */
export const SLOT_ENV_KEYS = [
  AGY_FORCE_FILE_TOKEN_ENV,
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
] as const;

/**
 * Safely deletes an account slot: links and junctions are removed without
 * following them, so nothing in the real home is touched.
 */
export function removeSlotDir(dir: string): void {
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) {
    unlinkLink(dir);
    return;
  }
  if (!st.isDirectory()) {
    unlinkSync(dir);
    return;
  }
  for (const entry of readdirSync(dir)) removeSlotDir(path.join(dir, entry));
  rmdirSync(dir);
}

/**
 * Prepares an isolated shadow HOME for a pooled Antigravity account slot.
 * Every entry of the real home is linked into the slot, so tools, dotfiles,
 * skills, MCP servers, plugins and conversations stay shared. Only the place
 * where agy keeps the sign-in is per slot:
 * - macOS: its own keychain plus `Library/Application Support/antigravity`;
 * - Linux: `.gemini/antigravity-cli/antigravity-oauth-token`, `~/.config/antigravity`, `~/.local/share/antigravity`;
 * - Windows: `.gemini/antigravity-cli/antigravity-oauth-token` plus `antigravity` in AppData\Roaming and AppData\Local.
 */
export function ensureSlotShadowHome(
  poolDir: string,
  accountId: string,
  realHome: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const slotHome = accountShadowHomeDir(poolDir, accountId);
  mkdirSync(slotHome, { recursive: true, mode: 0o700 });

  const skipTop = new Set([".Trash", "Library", ".config", ".local"]);
  if (platform !== "darwin") skipTop.add(".gemini");
  if (platform === "win32") skipTop.add("AppData");
  linkAllExcept(
    realHome,
    slotHome,
    (entry) => skipTop.has(entry) || (platform === "win32" && /^ntuser/i.test(entry)),
    platform,
  );
  if (platform !== "darwin") ensureSlotGemini(realHome, slotHome, platform);

  if (platform === "win32") {
    for (const part of ["Roaming", "Local"]) {
      const realPart = path.join(realHome, "AppData", part);
      const slotPart = path.join(slotHome, "AppData", part);
      mkdirSync(slotPart, { recursive: true });
      linkAllExcept(realPart, slotPart, (entry) => entry === "antigravity", platform);
      mkdirSync(path.join(slotPart, "antigravity"), { recursive: true });
    }
    return slotHome;
  }

  if (platform === "darwin") {
    // Symlink .config and .local directly on macOS
    for (const dirName of [".config", ".local"]) {
      const src = path.join(realHome, dirName);
      if (existsSync(src)) safeLink(src, path.join(slotHome, dirName));
    }

    const realLib = path.join(realHome, "Library");
    const slotLib = path.join(slotHome, "Library");
    mkdirSync(slotLib, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realLib)) {
        if (entry === "Keychains" || entry === "Application Support" || entry === "Preferences") continue;
        safeLink(path.join(realLib, entry), path.join(slotLib, entry));
      }
    } catch {}

    // Isolate Library/Preferences so `security default-keychain`/`list-keychains` never touches realHome's com.apple.security.plist
    const realPrefs = path.join(realLib, "Preferences");
    const slotPrefs = path.join(slotLib, "Preferences");
    mkdirSync(slotPrefs, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realPrefs)) {
        if (entry.startsWith("com.apple.security")) continue;
        safeLink(path.join(realPrefs, entry), path.join(slotPrefs, entry));
      }
    } catch {}

    const realAppSup = path.join(realLib, "Application Support");
    const slotAppSup = path.join(slotLib, "Application Support");
    mkdirSync(slotAppSup, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realAppSup)) {
        if (entry === "antigravity") continue;
        safeLink(path.join(realAppSup, entry), path.join(slotAppSup, entry));
      }
    } catch {}
    mkdirSync(path.join(slotAppSup, "antigravity"), { recursive: true, mode: 0o700 });

    // Isolated auto-unlocked macOS Keychain for this account slot
    const kcDir = path.join(slotLib, "Keychains");
    const kcPath = path.join(kcDir, "login.keychain-db");
    mkdirSync(kcDir, { recursive: true, mode: 0o700 });
    const kcEnv = { ...process.env, HOME: slotHome };
    if (!existsSync(kcPath)) {
      try {
        execFileSync("/usr/bin/security", ["create-keychain", "-p", "", kcPath], {
          env: kcEnv,
          stdio: "ignore",
        });
        execFileSync("/usr/bin/security", ["set-keychain-settings", kcPath], {
          env: kcEnv,
          stdio: "ignore",
        });
        execFileSync("/usr/bin/security", ["default-keychain", "-s", kcPath], {
          env: kcEnv,
          stdio: "ignore",
        });
        execFileSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", kcPath], {
          env: kcEnv,
          stdio: "ignore",
        });
      } catch {}
    }
    unlockSlotKeychain(slotHome);
  } else {
    // Linux / generic Unix: shadow .config and .local/share for antigravity while sharing the rest
    const realConfig = path.join(realHome, ".config");
    const slotConfig = path.join(slotHome, ".config");
    mkdirSync(slotConfig, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realConfig)) {
        if (entry === "antigravity") continue;
        safeLink(path.join(realConfig, entry), path.join(slotConfig, entry));
      }
    } catch {}
    mkdirSync(path.join(slotConfig, "antigravity"), { recursive: true, mode: 0o700 });

    const realLocal = path.join(realHome, ".local");
    const slotLocal = path.join(slotHome, ".local");
    mkdirSync(slotLocal, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realLocal)) {
        if (entry === "share") continue;
        safeLink(path.join(realLocal, entry), path.join(slotLocal, entry));
      }
    } catch {}
    const realShare = path.join(realLocal, "share");
    const slotShare = path.join(slotLocal, "share");
    mkdirSync(slotShare, { recursive: true, mode: 0o700 });
    try {
      for (const entry of readdirSync(realShare)) {
        if (entry === "antigravity") continue;
        safeLink(path.join(realShare, entry), path.join(slotShare, entry));
      }
    } catch {}
    mkdirSync(path.join(slotShare, "antigravity"), { recursive: true, mode: 0o700 });
  }

  return slotHome;
}

export function unlockSlotKeychain(slotHome: string): void {
  if (process.platform !== "darwin") return;
  const kcPath = path.join(slotHome, "Library", "Keychains", "login.keychain-db");
  if (!existsSync(kcPath)) return;
  try {
    execFileSync("/usr/bin/security", ["unlock-keychain", "-p", "", kcPath], {
      env: { ...process.env, HOME: slotHome },
      stdio: "ignore",
    });
  } catch {}
}

function defaultState(): StoredAgyPoolState {
  return {
    version: 1,
    initialized: false,
    cursor: 0,
    accounts: [],
    threadAccounts: {},
    sessionAccounts: {},
  };
}

const AGY_LOG_EMAIL_PATTERN = /(?:authenticated successfully as|applyAuthResult: email=)\s*([^\s,]+@[^\s,]+)/g;

/** Returns the signed-in Google account email from agy log text (the last one wins), or null. */
export function parseAgyLogEmail(text: string): string | null {
  let email: string | null = null;
  for (const m of text.matchAll(AGY_LOG_EMAIL_PATTERN)) email = m[1] ?? email;
  return email;
}

/** Reads the account email from a one-off agy log file and deletes that file. */
function readAgyLogEmail(logFile: string): string | null {
  try {
    return parseAgyLogEmail(readFileSync(logFile, "utf8"));
  } catch {
    return null;
  } finally {
    try {
      unlinkSync(logFile);
    } catch {}
  }
}

function runExecFile(
  cmd: string,
  args: string[],
  env: Record<string, string | undefined>,
  timeoutMs = 15000,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ""),
        stderr: String(stderr || (err ? err.message : "")),
        code: err && typeof (err as { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : err ? 1 : 0,
      });
    });
  });
}

interface PendingLoginProcess {
  sessionId: string;
  accountId: string;
  label: string;
  authUrl: string;
  startedAt: string;
  slotHome: string;
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  releaseWorker: () => void;
  output: string;
}

export interface AgyAccountPool {
  getStatus(): Promise<HostStatus>;
  checkAccounts(id?: string): Promise<HostStatus>;
  importCliAccount(opts?: { label?: string }): Promise<HostStatus>;
  startCodeLogin(opts: {
    id?: string;
    label?: string;
    retainWorker?: () => () => void;
  }): Promise<HostStatus>;
  completeCodeLogin(opts: { sessionId?: string; code: string }): Promise<HostStatus>;
  cancelCodeLogin(opts?: { sessionId?: string }): Promise<HostStatus>;
  updateAccount(opts: {
    id: string;
    enabled?: boolean;
    label?: string;
    makeNext?: boolean;
    clearQuota?: boolean;
  }): Promise<HostStatus>;
  removeAccount(id: string): Promise<HostStatus>;
  resolveLaunchSpec(spec: AgyAcpLaunchSpec, context: PoolRequestContext): AgyAcpLaunchSpec;
  dispose(): void;
}

export function createAgyAccountPool(options: AgyAccountPoolOptions = {}): AgyAccountPool {
  const realHome = options.homeDir ?? os.homedir();
  const poolDir = options.poolDir ?? defaultPoolDir(realHome);
  const statePath = path.join(poolDir, "pool.json");
  const findAgy = options.findAgyBinary ?? (() => findAgyCommand(realHome));
  const findWrapper = options.findWrapperBinary ?? (() => findAgyWrapperCommand(realHome));
  const nowIso = options.now ?? (() => new Date().toISOString());
  const platform = options.platform ?? process.platform;

  let pendingLogin: PendingLoginProcess | null = null;

  function loadState(): StoredAgyPoolState {
    try {
      const raw = JSON.parse(readFileSync(statePath, "utf8")) as Partial<StoredAgyPoolState>;
      return {
        version: 1,
        initialized: Boolean(raw.initialized),
        cursor: Number.isInteger(raw.cursor) && (raw.cursor ?? 0) >= 0 ? Number(raw.cursor) : 0,
        accounts: Array.isArray(raw.accounts)
          ? raw.accounts.map((a) => ({
              id: String(a.id),
              label: String(a.label || a.id),
              enabled: a.enabled !== false,
              useSystemHome: Boolean(a.useSystemHome),
              status: a.status === "signed_in" || a.status === "signed_out" ? a.status : "unknown",
              email: typeof a.email === "string" ? a.email : null,
              lastUsedAt: typeof a.lastUsedAt === "string" ? a.lastUsedAt : null,
              lastCheckedAt: typeof a.lastCheckedAt === "string" ? a.lastCheckedAt : null,
              quotaExhaustedUntil: typeof a.quotaExhaustedUntil === "string" ? a.quotaExhaustedUntil : null,
              quotaError: typeof a.quotaError === "string" ? a.quotaError : null,
              quotas: Array.isArray(a.quotas) ? a.quotas : [],
            }))
          : [],
        threadAccounts: raw.threadAccounts && typeof raw.threadAccounts === "object" ? { ...raw.threadAccounts } : {},
        sessionAccounts:
          raw.sessionAccounts && typeof raw.sessionAccounts === "object" ? { ...raw.sessionAccounts } : {},
      };
    } catch {
      return defaultState();
    }
  }

  function saveState(state: StoredAgyPoolState): void {
    mkdirSync(poolDir, { recursive: true, mode: 0o700 });
    const trimMap = (m: Record<string, string>) => {
      const keys = Object.keys(m);
      if (keys.length <= MAX_THREAD_BINDINGS) return m;
      const keep = keys.slice(keys.length - MAX_THREAD_BINDINGS);
      return Object.fromEntries(keep.map((k) => [k, m[k]!]));
    };
    const next: StoredAgyPoolState = {
      ...state,
      threadAccounts: trimMap(state.threadAccounts),
      sessionAccounts: trimMap(state.sessionAccounts),
    };
    const tmp = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, statePath);
  }

  function homeForAccount(acc: StoredAgyAccount): string {
    if (acc.useSystemHome) return realHome;
    return ensureSlotShadowHome(poolDir, acc.id, realHome, platform);
  }

  function envForAccount(acc: StoredAgyAccount): Record<string, string> {
    const slotHome = homeForAccount(acc);
    if (!acc.useSystemHome) {
      unlockSlotKeychain(slotHome);
    }
    return {
      HOME: slotHome,
      BB_AGY_POOL_DIR: poolDir,
      BB_AGY_ACCOUNT_ID: acc.id,
      BB_AGY_REAL_HOME: realHome,
      BB_AGY_REAL_ENV: JSON.stringify(
        Object.fromEntries(SLOT_ENV_KEYS.map((key) => [key, process.env[key] ?? null])),
      ),
      ...(acc.useSystemHome ? {} : slotEnvOverrides(slotHome, platform)),
    };
  }

  function nextAccountId(state: StoredAgyPoolState): string {
    const used = new Set(state.accounts.map((a) => a.id));
    for (let i = 1; i < 1000; i++) {
      const cand = `account-${i}`;
      if (!used.has(cand)) return cand;
    }
    return `account-${Date.now()}`;
  }

  function eligibleAccounts(state: StoredAgyPoolState, nowMs = Date.now()): StoredAgyAccount[] {
    return state.accounts.filter(
      (a) =>
        a.enabled &&
        a.status === "signed_in" &&
        !isAccountQuotaExhausted(a, nowMs) &&
        !hasZeroPrimaryQuota(a.quotas),
    );
  }

  function nextInRotationId(state: StoredAgyPoolState, nowMs = Date.now()): string | null {
    const pool = eligibleAccounts(state, nowMs);
    if (pool.length === 0) return null;
    const ordered = state.accounts;
    const len = ordered.length;
    if (len === 0) return null;
    const start = state.cursor % len;
    for (let off = 0; off < len; off++) {
      const acc = ordered[(start + off) % len]!;
      if (pool.some((e) => e.id === acc.id)) return acc.id;
    }
    return pool[0]!.id;
  }

  function pickNextAccount(state: StoredAgyPoolState, nowMs = Date.now()): StoredAgyAccount | null {
    const pool = eligibleAccounts(state, nowMs);
    if (pool.length === 0) {
      // Fallback: if all accounts are quota-exhausted, try any enabled signed_in account
      const anySigned = state.accounts.filter((a) => a.enabled && a.status === "signed_in");
      if (anySigned.length === 0) return null;
      return anySigned[0]!;
    }
    const len = state.accounts.length;
    const start = state.cursor % len;
    for (let off = 0; off < len; off++) {
      const idx = (start + off) % len;
      const acc = state.accounts[idx]!;
      if (pool.some((e) => e.id === acc.id)) {
        state.cursor = (idx + 1) % len;
        return acc;
      }
    }
    return pool[0]!;
  }

  async function probeSingleAccount(acc: StoredAgyAccount): Promise<StoredAgyAccount> {
    const agyBin = findAgy();
    const checkedAt = nowIso();
    if (!agyBin) {
      return { ...acc, lastCheckedAt: checkedAt };
    }
    const accEnv = { ...process.env, ...envForAccount(acc) };
    // agy logs "authenticated successfully as <email>" on start; a private log file gives the account email.
    const logFile = path.join(os.tmpdir(), `agy-pool-usage-${randomUUID()}.log`);
    let res = await runExecFile(agyBin, ["--log-file", logFile, "usage"], accEnv, 15000);
    if (!res.ok && /flag provided but not defined|unknown flag/i.test(res.stderr)) {
      res = await runExecFile(agyBin, ["usage"], accEnv, 15000);
    }
    const email = readAgyLogEmail(logFile);
    const combined = `${res.stdout}\n${res.stderr}`;
    if (res.ok) {
      const quotas = parseAgyUsageOutput(res.stdout);
      const exhausted = hasZeroPrimaryQuota(quotas);
      const earliestReset = primaryQuotaBuckets(quotas)
        .filter((q) => q.remainingPct <= 0 && q.resetsAt)
        .map((q) => q.resetsAt!)
        .sort()[0] ?? null;
      return {
        ...acc,
        status: "signed_in",
        email: email ?? acc.email ?? null,
        quotas,
        lastCheckedAt: checkedAt,
        quotaExhaustedUntil: exhausted ? earliestReset ?? new Date(Date.now() + DEFAULT_QUOTA_COOLDOWN_MS).toISOString() : null,
        quotaError: exhausted ? "agy usage reports 0% quota left" : null,
      };
    }
    if (/please sign in|not signed in|authentication required|unauthenticated/i.test(combined)) {
      return {
        ...acc,
        status: "signed_out",
        email: null,
        quotas: [],
        lastCheckedAt: checkedAt,
      };
    }
    return {
      ...acc,
      status: acc.status === "signed_in" ? "signed_in" : "unknown",
      lastCheckedAt: checkedAt,
    };
  }

  async function ensureInitialized(state: StoredAgyPoolState): Promise<StoredAgyPoolState> {
    if (state.initialized || state.accounts.length > 0) return state;
    const agyBin = findAgy();
    if (!agyBin) return state;

    const systemAcc: StoredAgyAccount = {
      id: "account-1",
      label: "Main account (CLI)",
      enabled: true,
      useSystemHome: true,
      status: "unknown",
      email: null,
      lastUsedAt: null,
      lastCheckedAt: null,
      quotaExhaustedUntil: null,
      quotaError: null,
      quotas: [],
    };
    const probed = await probeSingleAccount(systemAcc);
    state.initialized = true;
    if (probed.status === "signed_in") {
      state.accounts.push(probed);
    }
    saveState(state);
    return state;
  }

  function buildStatus(state: StoredAgyPoolState): HostStatus {
    const agyPath = findAgy();
    const wrapperPath = findWrapper();
    const problems: string[] = [];
    if (!agyPath) {
      problems.push("Antigravity CLI (`agy`) was not found on PATH (checked ~/.local/bin, /opt/homebrew/bin, /usr/local/bin and $PATH).");
    }
    const nowMs = Date.now();
    const nextId = nextInRotationId(state, nowMs);
    const counts = new Map<string, number>();
    for (const accId of Object.values(state.threadAccounts)) {
      counts.set(accId, (counts.get(accId) ?? 0) + 1);
    }

    const accounts: AgyAccountView[] = state.accounts.map((a) => ({
      id: a.id,
      label: a.label,
      enabled: a.enabled,
      useSystemHome: a.useSystemHome,
      status: a.status,
      email: a.email,
      lastUsedAt: a.lastUsedAt,
      lastCheckedAt: a.lastCheckedAt,
      quotaExhaustedUntil: isAccountQuotaExhausted(a, nowMs) ? a.quotaExhaustedUntil : null,
      quotaError: isAccountQuotaExhausted(a, nowMs) ? a.quotaError : null,
      quotas: a.quotas,
      assignedThreads: counts.get(a.id) ?? 0,
      isNextInRotation: a.id === nextId,
    }));

    const pendingAuth: PendingAuthView | null = pendingLogin
      ? {
          sessionId: pendingLogin.sessionId,
          accountId: pendingLogin.accountId,
          label: pendingLogin.label,
          authUrl: pendingLogin.authUrl,
          startedAt: pendingLogin.startedAt,
        }
      : null;

    return {
      platform: process.platform,
      agyFound: agyPath !== null,
      agyPath,
      wrapperPath,
      poolDir,
      cursor: state.cursor,
      totalAssignedThreads: Object.keys(state.threadAccounts).length,
      accounts,
      pendingAuth,
      problems,
    };
  }

  function cleanupPendingLogin(): void {
    if (!pendingLogin) return;
    clearTimeout(pendingLogin.timer);
    try {
      if (!pendingLogin.child.killed) pendingLogin.child.kill("SIGTERM");
    } catch {}
    try {
      pendingLogin.releaseWorker();
    } catch {}
    pendingLogin = null;
  }

  return {
    async getStatus(): Promise<HostStatus> {
      const state = await ensureInitialized(loadState());
      return buildStatus(state);
    },

    async checkAccounts(id?: string): Promise<HostStatus> {
      const state = await ensureInitialized(loadState());
      const targets = id ? state.accounts.filter((a) => a.id === id) : state.accounts;
      for (const acc of targets) {
        const updated = await probeSingleAccount(acc);
        const idx = state.accounts.findIndex((a) => a.id === acc.id);
        if (idx >= 0) state.accounts[idx] = updated;
      }
      saveState(state);
      return buildStatus(state);
    },

    async importCliAccount(opts?: { label?: string }): Promise<HostStatus> {
      const state = loadState();
      const existing = state.accounts.find((a) => a.useSystemHome);
      const acc: StoredAgyAccount = existing ?? {
        id: nextAccountId(state),
        label: opts?.label?.trim() || "Main account (CLI)",
        enabled: true,
        useSystemHome: true,
        status: "unknown",
        email: null,
        lastUsedAt: null,
        lastCheckedAt: null,
        quotaExhaustedUntil: null,
        quotaError: null,
        quotas: [],
      };
      if (opts?.label?.trim()) acc.label = opts.label.trim();
      const probed = await probeSingleAccount(acc);
      if (probed.status !== "signed_in") {
        throw new Error("The system agy account is not signed in. Run `agy` in a terminal to sign in, or add an account via a sign-in link.");
      }
      if (existing) {
        const idx = state.accounts.findIndex((a) => a.id === existing.id);
        if (idx >= 0) state.accounts[idx] = probed;
      } else {
        state.accounts.push(probed);
      }
      state.initialized = true;
      saveState(state);
      return buildStatus(state);
    },

    async startCodeLogin(opts): Promise<HostStatus> {
      const agyBin = findAgy();
      if (!agyBin) {
        throw new Error("Antigravity CLI (`agy`) was not found on this host.");
      }
      cleanupPendingLogin();

      const state = await ensureInitialized(loadState());
      let acc = opts.id ? state.accounts.find((a) => a.id === opts.id) : undefined;
      if (acc && acc.useSystemHome) {
        throw new Error("Sign in to the system account in a terminal (`agy`), or add a new isolated account instead.");
      }
      if (!acc) {
        const id = opts.id?.trim() || nextAccountId(state);
        const label = opts.label?.trim() || `Antigravity #${state.accounts.length + 1}`;
        acc = {
          id,
          label,
          enabled: true,
          useSystemHome: false,
          status: "signed_out",
          email: null,
          lastUsedAt: null,
          lastCheckedAt: null,
          quotaExhaustedUntil: null,
          quotaError: null,
          quotas: [],
        };
        state.accounts.push(acc);
        state.initialized = true;
        saveState(state);
      } else if (opts.label?.trim()) {
        acc.label = opts.label.trim();
        saveState(state);
      }

      const slotHome = ensureSlotShadowHome(poolDir, acc.id, realHome, platform);
      const loginEnv = { ...process.env, ...envForAccount(acc) };
      const child = spawn(agyBin, ["acp", "--login"], {
        env: loginEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const authUrl = await new Promise<string>((resolve, reject) => {
        let collected = "";
        let settled = false;
        const timeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill("SIGTERM"); } catch {}
          reject(new Error(`\`agy acp --login\` did not print a sign-in link within 15s. Output: ${collected.slice(0, 300)}`));
        }, 15000);

        const onChunk = (chunk: Buffer) => {
          collected += chunk.toString("utf8");
          const match = collected.match(/https:\/\/accounts\.google\.com\/[^\s\r\n]+/);
          if (match && !settled) {
            settled = true;
            clearTimeout(timeout);
            resolve(match[0]);
          }
        };
        child.stdout?.on("data", onChunk);
        child.stderr?.on("data", onChunk);
        child.on("error", (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(err);
          }
        });
        child.on("close", (code) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error(`agy acp --login exited with code ${code}: ${collected.slice(0, 300)}`));
          }
        });
      });

      const releaseWorker = opts.retainWorker ? opts.retainWorker() : () => {};
      const sessionId = randomUUID();
      const timer = setTimeout(() => {
        if (pendingLogin?.sessionId === sessionId) cleanupPendingLogin();
      }, LOGIN_SESSION_TTL_MS);

      pendingLogin = {
        sessionId,
        accountId: acc.id,
        label: acc.label,
        authUrl,
        startedAt: nowIso(),
        slotHome,
        child,
        timer,
        releaseWorker,
        output: "",
      };
      child.stdout?.on("data", (d: Buffer) => {
        if (pendingLogin?.sessionId === sessionId) pendingLogin.output += d.toString("utf8");
      });
      child.stderr?.on("data", (d: Buffer) => {
        if (pendingLogin?.sessionId === sessionId) pendingLogin.output += d.toString("utf8");
      });

      return buildStatus(loadState());
    },

    async completeCodeLogin({ sessionId, code }): Promise<HostStatus> {
      const pending = pendingLogin;
      if (!pending || (sessionId && pending.sessionId !== sessionId)) {
        throw new Error("No sign-in is in progress (it expires after 10 minutes). Start the sign-in again.");
      }

      const trimmed = code.trim();
      if (!trimmed) throw new Error("The authorization code is empty.");

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const dl = setTimeout(() => {
          reject(new Error("Timed out confirming the authorization code (30s)."));
        }, 30000);
        pending.child.once("close", (c) => {
          clearTimeout(dl);
          resolve(c);
        });
        pending.child.once("error", (err) => {
          clearTimeout(dl);
          reject(err);
        });
        pending.child.stdin?.write(`${trimmed}\n`);
        pending.child.stdin?.end();
      });

      const accountId = pending.accountId;
      const outLog = pending.output;
      cleanupPendingLogin();

      const state = loadState();
      const idx = state.accounts.findIndex((a) => a.id === accountId);
      if (idx < 0) throw new Error(`Account ${accountId} is not in the pool.`);

      const probed = await probeSingleAccount(state.accounts[idx]!);
      state.accounts[idx] = probed;
      saveState(state);

      if (probed.status !== "signed_in") {
        throw new Error(
          `Sign-in was not confirmed (exit=${exitCode}): ${outLog.trim().slice(-240) || "agy usage does not see an active session"}`,
        );
      }
      return buildStatus(state);
    },

    async cancelCodeLogin({ sessionId } = {}): Promise<HostStatus> {
      if (!sessionId || pendingLogin?.sessionId === sessionId) {
        cleanupPendingLogin();
      }
      return buildStatus(loadState());
    },

    async updateAccount({ id, enabled, label, makeNext, clearQuota }): Promise<HostStatus> {
      const state = loadState();
      const idx = state.accounts.findIndex((a) => a.id === id);
      if (idx < 0) throw new Error(`Account ${id} not found.`);
      const acc = state.accounts[idx]!;
      if (typeof enabled === "boolean") acc.enabled = enabled;
      if (typeof label === "string" && label.trim()) acc.label = label.trim();
      if (clearQuota) {
        acc.quotaExhaustedUntil = null;
        acc.quotaError = null;
      }
      if (makeNext) {
        state.cursor = idx;
      }
      saveState(state);
      return buildStatus(state);
    },

    async removeAccount(id: string): Promise<HostStatus> {
      if (pendingLogin?.accountId === id) cleanupPendingLogin();
      const state = loadState();
      const target = state.accounts.find((a) => a.id === id);
      state.accounts = state.accounts.filter((a) => a.id !== id);
      for (const [k, v] of Object.entries(state.threadAccounts)) {
        if (v === id) delete state.threadAccounts[k];
      }
      for (const [k, v] of Object.entries(state.sessionAccounts)) {
        if (v === id) delete state.sessionAccounts[k];
      }
      if (state.accounts.length > 0) {
        state.cursor = state.cursor % state.accounts.length;
      } else {
        state.cursor = 0;
      }
      saveState(state);
      if (target && !target.useSystemHome) {
        try {
          removeSlotDir(accountSlotDir(poolDir, id));
        } catch {}
      }
      return buildStatus(state);
    },

    resolveLaunchSpec(spec: AgyAcpLaunchSpec, context: PoolRequestContext): AgyAcpLaunchSpec {
      const state = loadState();
      if (state.accounts.length === 0) {
        return spec;
      }

      const nowMs = Date.now();
      let chosen: StoredAgyAccount | undefined;

      // 1. Existing thread/session affinity
      const existingId =
        (context.threadId ? state.threadAccounts[context.threadId] : undefined) ||
        (context.providerThreadId ? state.sessionAccounts[context.providerThreadId] : undefined) ||
        (context.sourceProviderThreadId ? state.sessionAccounts[context.sourceProviderThreadId] : undefined);

      if (existingId) {
        const pinned = state.accounts.find((a) => a.id === existingId);
        if (
          pinned &&
          pinned.enabled &&
          pinned.status === "signed_in" &&
          !isAccountQuotaExhausted(pinned, nowMs) &&
          !hasZeroPrimaryQuota(pinned.quotas)
        ) {
          chosen = pinned;
        }
      }

      // 2. Round-robin selection for new threads or quota-exhausted pinned accounts
      if (!chosen) {
        chosen = pickNextAccount(state, nowMs) ?? undefined;
      }
      if (!chosen) return spec;

      chosen.lastUsedAt = nowIso();
      if (context.threadId) state.threadAccounts[context.threadId] = chosen.id;
      if (context.providerThreadId) state.sessionAccounts[context.providerThreadId] = chosen.id;
      saveState(state);

      const accountEnv = envForAccount(chosen);
      if (context.threadId) accountEnv.BB_AGY_THREAD_ID = context.threadId;

      return {
        ...spec,
        env: {
          ...spec.env,
          ...accountEnv,
        },
      };
    },

    dispose(): void {
      cleanupPendingLogin();
    },
  };
}
