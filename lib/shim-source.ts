import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Self-contained ACP stdio shim materialized into `<poolDir>/bin/acp-stdio-shim.mjs`
 * so the bundled single-file `host.js` works on every BB host without extra loose files.
 */
export const ACP_SHIM_SOURCE = `#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const QUOTA_ERROR_PATTERN =
  /resource_exhausted|quota exceeded|usage quota|rate limit|rate limited|too many requests|limit reached|five hour limit|weekly limit|\\b429\\b/i;

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;

const [command = "agy_acp_server.par", ...rawArgs] = process.argv.slice(2);
const commandArgs = rawArgs.length ? rawArgs : ["--stdio"];

const poolDir = process.env.BB_AGY_POOL_DIR?.trim() || "";
const realHome = process.env.BB_AGY_REAL_HOME?.trim() || os.homedir();
const threadId = process.env.BB_AGY_THREAD_ID?.trim() || "";
let currentAccountId = process.env.BB_AGY_ACCOUNT_ID?.trim() || "";

let savedInitializeParams = null;
let savedSessionParams = null;
const savedConfigOptions = new Map();

let clientSessionId = null;
let childSessionId = null;

const pendingSessionNewIds = new Set();
const activePrompts = new Map();
const triedAccountsByPrompt = new Map();
const internalRequests = new Map();
let internalSeq = 0;
let switchingAccount = false;
const queuedStdinLines = [];

function isQuotaError(errorLike) {
  if (!errorLike) return false;
  if (typeof errorLike === "string") return QUOTA_ERROR_PATTERN.test(errorLike);
  if (typeof errorLike === "object") {
    if (errorLike.code === 429 || errorLike.code === -32011) return true;
    const text = \`\${typeof errorLike.message === "string" ? errorLike.message : ""} \${JSON.stringify(errorLike.data ?? {})}\`;
    return QUOTA_ERROR_PATTERN.test(text);
  }
  return false;
}

function parseDurationFromErrorText(text) {
  const minMatch = text.match(/\\b(\\d+)\\s*(?:m|min|mins|minute|minutes)\\b/i);
  const secMatch = text.match(/\\b(\\d+)\\s*(?:s|sec|secs|second|seconds)\\b/i);
  const hourMatch = text.match(/\\b(\\d+)\\s*(?:h|hr|hrs|hour|hours)\\b/i);
  let totalSec = 0;
  if (hourMatch?.[1]) totalSec += Number(hourMatch[1]) * 3600;
  if (minMatch?.[1]) totalSec += Number(minMatch[1]) * 60;
  if (secMatch?.[1]) totalSec += Number(secMatch[1]);
  return totalSec > 0 ? totalSec * 1000 : null;
}

function computeCooldownUntil(errorLike) {
  const text =
    typeof errorLike === "string"
      ? errorLike
      : typeof errorLike?.message === "string"
        ? errorLike.message
        : JSON.stringify(errorLike ?? "");
  const ms = parseDurationFromErrorText(text) ?? DEFAULT_COOLDOWN_MS;
  return new Date(Date.now() + ms).toISOString();
}

function readPoolState() {
  if (!poolDir) return null;
  try {
    return JSON.parse(readFileSync(path.join(poolDir, "pool.json"), "utf8"));
  } catch {
    return null;
  }
}

function writePoolState(state) {
  if (!poolDir) return;
  mkdirSync(poolDir, { recursive: true, mode: 0o700 });
  const target = path.join(poolDir, "pool.json");
  const tmp = \`\${target}.\${process.pid}.tmp\`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\\n", { mode: 0o600 });
  renameSync(tmp, target);
}

function unlockKeychainIfNeeded(slotHome) {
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

function envForPoolAccount(acc) {
  const slotHome = acc.useSystemHome
    ? realHome
    : path.join(poolDir, "accounts", acc.id, "home");
  if (!acc.useSystemHome) unlockKeychainIfNeeded(slotHome);
  // Mirrors slotEnvOverrides() in lib/account-pool.ts. Start from the host's
  // own values (BB_AGY_REAL_ENV), so switching from an isolated slot to the
  // system account never keeps the previous slot's overrides.
  const nextEnv = { ...process.env, HOME: slotHome, BB_AGY_ACCOUNT_ID: acc.id };
  let realEnv = {};
  try { realEnv = JSON.parse(process.env.BB_AGY_REAL_ENV || "{}"); } catch {}
  for (const [key, value] of Object.entries(realEnv)) {
    if (typeof value === "string") nextEnv[key] = value;
    else delete nextEnv[key];
  }
  if (!acc.useSystemHome && process.platform !== "darwin") {
    nextEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    if (process.platform === "win32") {
      nextEnv.USERPROFILE = slotHome;
      nextEnv.APPDATA = path.join(slotHome, "AppData", "Roaming");
      nextEnv.LOCALAPPDATA = path.join(slotHome, "AppData", "Local");
    } else {
      nextEnv.XDG_CONFIG_HOME = path.join(slotHome, ".config");
      nextEnv.XDG_DATA_HOME = path.join(slotHome, ".local", "share");
    }
  }
  return nextEnv;
}

function markAndPickFallbackAccount(failedId, errorLike, triedSet) {
  const state = readPoolState();
  if (!state || !Array.isArray(state.accounts)) return null;

  const nowMs = Date.now();
  const failed = state.accounts.find((a) => a.id === failedId);
  if (failed) {
    failed.quotaExhaustedUntil = computeCooldownUntil(errorLike);
    failed.quotaError = String(errorLike?.message || errorLike || "quota_exhausted").slice(0, 240);
  }

  const healthy = state.accounts.filter((a) => {
    if (!a.enabled || a.status !== "signed_in" || triedSet.has(a.id)) return false;
    if (a.quotaExhaustedUntil && Date.parse(a.quotaExhaustedUntil) > nowMs) return false;
    return true;
  });

  if (healthy.length === 0) {
    writePoolState(state);
    return null;
  }

  const chosen = healthy[0];
  chosen.lastUsedAt = new Date().toISOString();
  if (threadId) {
    state.threadAccounts = state.threadAccounts || {};
    state.threadAccounts[threadId] = chosen.id;
  }
  if (clientSessionId) {
    state.sessionAccounts = state.sessionAccounts || {};
    state.sessionAccounts[clientSessionId] = chosen.id;
  }
  writePoolState(state);
  return chosen;
}

function rewriteSessionId(obj, fromId, toId) {
  if (!obj || typeof obj !== "object" || !fromId || !toId || fromId === toId) return obj;
  if (Array.isArray(obj)) return obj.map((v) => rewriteSessionId(v, fromId, toId));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = k === "sessionId" && v === fromId ? toId : rewriteSessionId(v, fromId, toId);
  }
  return out;
}

function sendToClient(msg) {
  process.stdout.write(\`\${JSON.stringify(msg)}\\n\`);
}

let child = null;
let childRl = null;

function sendInternal(method, params) {
  const id = \`__agy_pool_internal_\${++internalSeq}\`;
  return new Promise((resolve, reject) => {
    internalRequests.set(id, { resolve, reject });
    child.stdin.write(\`\${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\\n\`);
  });
}

function spawnChild(env) {
  const proc = spawn(command, commandArgs, {
    stdio: ["pipe", "pipe", "inherit"],
    env,
  });
  child = proc;
  childRl = createInterface({ input: proc.stdout });
  childRl.on("line", (line) => handleChildLine(proc, line));
  proc.on("exit", (code, signal) => {
    if (child !== proc) return;
    if (switchingAccount) return;
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
  proc.on("error", (err) => {
    if (child !== proc) return;
    process.stderr.write(\`[agy-pool-shim] child error: \${err.message}\\n\`);
    process.exit(1);
  });
}

async function failoverPrompt(promptId, promptMsg, errorLike) {
  if (!poolDir || !currentAccountId) return false;
  const tried = triedAccountsByPrompt.get(promptId) ?? new Set([currentAccountId]);
  tried.add(currentAccountId);
  triedAccountsByPrompt.set(promptId, tried);

  const nextAcc = markAndPickFallbackAccount(currentAccountId, errorLike, tried);
  if (!nextAcc) return false;

  switchingAccount = true;
  const oldChild = child;
  try {
    try { oldChild?.kill("SIGTERM"); } catch {}
    currentAccountId = nextAcc.id;
    spawnChild(envForPoolAccount(nextAcc));

    await sendInternal("initialize", savedInitializeParams ?? { protocolVersion: 1 });

    if (clientSessionId && savedSessionParams) {
      try {
        await sendInternal("session/load", {
          sessionId: clientSessionId,
          cwd: savedSessionParams.cwd || process.cwd(),
          mcpServers: savedSessionParams.mcpServers || [],
        });
        childSessionId = clientSessionId;
      } catch {
        const fresh = await sendInternal("session/new", {
          cwd: savedSessionParams.cwd || process.cwd(),
          mcpServers: savedSessionParams.mcpServers || [],
        });
        childSessionId = fresh?.sessionId || clientSessionId;
      }
    }

    for (const [configId, value] of savedConfigOptions.entries()) {
      if (childSessionId) {
        try {
          await sendInternal("session/set_config_option", {
            sessionId: childSessionId,
            configId,
            value,
          });
        } catch {}
      }
    }

    const retried = rewriteSessionId(promptMsg, clientSessionId, childSessionId);
    switchingAccount = false;
    child.stdin.write(\`\${JSON.stringify(retried)}\\n\`);

    while (queuedStdinLines.length > 0) {
      forwardClientLine(queuedStdinLines.shift());
    }
    return true;
  } catch (err) {
    switchingAccount = false;
    process.stderr.write(\`[agy-pool-shim] failover failed: \${err?.message || err}\\n\`);
    return false;
  }
}

function handleChildLine(proc, line) {
  if (proc !== child) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(\`\${line}\\n\`);
    return;
  }

  if (typeof msg.id === "string" && internalRequests.has(msg.id)) {
    const { resolve, reject } = internalRequests.get(msg.id);
    internalRequests.delete(msg.id);
    if (msg.error) reject(msg.error);
    else resolve(msg.result);
    return;
  }

  if (msg.id !== undefined && pendingSessionNewIds.has(msg.id)) {
    pendingSessionNewIds.delete(msg.id);
    if (msg.result?.sessionId) {
      clientSessionId = msg.result.sessionId;
      childSessionId = msg.result.sessionId;
    }
  }

  if (msg.id !== undefined && activePrompts.has(msg.id)) {
    const promptMsg = activePrompts.get(msg.id);
    if (msg.error && isQuotaError(msg.error)) {
      void failoverPrompt(msg.id, promptMsg, msg.error).then((recovered) => {
        if (!recovered) {
          activePrompts.delete(msg.id);
          triedAccountsByPrompt.delete(msg.id);
          sendToClient(rewriteSessionId(msg, childSessionId, clientSessionId));
        }
      });
      return;
    }
    activePrompts.delete(msg.id);
    triedAccountsByPrompt.delete(msg.id);
  }

  sendToClient(rewriteSessionId(msg, childSessionId, clientSessionId));
}

function forwardClientLine(line) {
  if (switchingAccount) {
    queuedStdinLines.push(line);
    return;
  }
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    child?.stdin.write(\`\${line}\\n\`);
    return;
  }

  if (msg.method === "initialize") {
    savedInitializeParams = msg.params ?? { protocolVersion: 1 };
  } else if (msg.method === "session/new") {
    savedSessionParams = msg.params ?? {};
    if (msg.id !== undefined) pendingSessionNewIds.add(msg.id);
  } else if (msg.method === "session/fork") {
    // Only capture the forked session id when this shim owns no session yet
    // (cold fork). Live handoff forks run on the parent's connection and must
    // leave the parent's clientSessionId/childSessionId untouched.
    if (!clientSessionId) {
      savedSessionParams = msg.params ?? {};
      if (msg.id !== undefined) pendingSessionNewIds.add(msg.id);
    }
  } else if (msg.method === "session/load" || msg.method === "session/resume") {
    savedSessionParams = msg.params ?? {};
    if (msg.params?.sessionId) {
      clientSessionId = msg.params.sessionId;
      childSessionId = msg.params.sessionId;
    }
  } else if (msg.method === "session/set_config_option" && msg.params?.configId) {
    savedConfigOptions.set(msg.params.configId, msg.params.value);
  } else if (msg.method === "session/prompt" && msg.id !== undefined) {
    activePrompts.set(msg.id, msg);
    if (!triedAccountsByPrompt.has(msg.id) && currentAccountId) {
      triedAccountsByPrompt.set(msg.id, new Set([currentAccountId]));
    }
  }

  const rewritten = rewriteSessionId(msg, clientSessionId, childSessionId);
  child?.stdin.write(\`\${JSON.stringify(rewritten)}\\n\`);
}

if (process.env.HOME && process.env.HOME !== realHome) {
  unlockKeychainIfNeeded(process.env.HOME);
}
spawnChild(process.env);

const stdinRl = createInterface({ input: process.stdin });
stdinRl.on("line", (line) => forwardClientLine(line));
stdinRl.on("close", () => {
  try { child?.stdin.end(); } catch {}
});
process.on("SIGTERM", () => {
  try { child?.kill("SIGTERM"); } catch {}
  process.exit(0);
});
process.on("SIGINT", () => {
  try { child?.kill("SIGINT"); } catch {}
  process.exit(0);
});
`;

export function ensureMaterializedShim(poolDir: string): string {
  const binDir = path.join(poolDir, "bin");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const shimPath = path.join(binDir, "acp-stdio-shim.mjs");
  let needsWrite = true;
  if (existsSync(shimPath)) {
    try {
      needsWrite = readFileSync(shimPath, "utf8") !== ACP_SHIM_SOURCE;
    } catch {}
  }
  if (needsWrite) {
    const tmp = `${shimPath}.${process.pid}.tmp`;
    writeFileSync(tmp, ACP_SHIM_SOURCE, { mode: 0o755 });
    renameSync(tmp, shimPath);
    try {
      chmodSync(shimPath, 0o755);
    } catch {}
  }
  return shimPath;
}
