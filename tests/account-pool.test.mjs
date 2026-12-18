import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createAgyAccountPool,
  ensureSlotShadowHome,
  hasZeroPrimaryQuota,
  isAccountQuotaExhausted,
  isAgyQuotaError,
  parseAgyLogEmail,
  parseAgyUsageOutput,
  removeSlotDir,
} from "../lib/account-pool.ts";
import { ACP_SHIM_SOURCE, ensureMaterializedShim } from "../lib/shim-source.ts";
import { AGY_POOL_MODELS, resolveAgyVariantModelId } from "../lib/model-catalog.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeTempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("AGY_POOL_MODELS exposes only curated Gemini models with native reasoning levels", () => {
  assert.deepEqual(
    AGY_POOL_MODELS.map((m) => m.id),
    ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen"],
  );
  const helium = AGY_POOL_MODELS.find((m) => m.id === "gemini-helium");
  assert.ok(helium);
  assert.equal(helium.displayName, "Gemini Helium");
  assert.equal(helium.defaultReasoningEffort, "high");
  assert.deepEqual(
    helium.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ["low", "medium", "high", "xhigh"],
  );
  assert.equal(
    AGY_POOL_MODELS.some((m) => /claude/i.test(m.id) || /claude/i.test(m.displayName)),
    false,
  );
  assert.equal(resolveAgyVariantModelId("gemini-4-neon", "xhigh"), "gemini-4-neon-xhigh");
  assert.equal(resolveAgyVariantModelId("gemini-4-neon"), "gemini-4-neon-high");
  assert.equal(resolveAgyVariantModelId("gemini-4-carbon", "xhigh"), "gemini-4-carbon-high");
  assert.equal(resolveAgyVariantModelId("gemini-helium"), "gemini-helium-high");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "xhigh"), "gemini-helium-xhigh");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "medium"), "gemini-helium-medium");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "low"), "gemini-helium-low");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "max"), "gemini-helium-xhigh");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "none"), "gemini-helium-low");
  assert.equal(resolveAgyVariantModelId("gemini-helium-low", "high"), "gemini-helium-high");
  assert.equal(resolveAgyVariantModelId("gemini-4-helium"), "gemini-helium-high");
  assert.equal(resolveAgyVariantModelId("gemini-4-helium-xhigh"), "gemini-helium-xhigh");
  assert.equal(resolveAgyVariantModelId("gemini-4-hydrogen", "low"), "gemini-4-hydrogen-low");
  assert.equal(resolveAgyVariantModelId("gemini-4-neon-low", "high"), "gemini-4-neon-high");
});

test("parseAgyUsageOutput parses TSV quota rows and ignores 1970 epoch reset", () => {
  const sample = [
    "Gemini Models\t5 Hour Limit Remaining\t100%\t2026-12-06T20:00:00Z",
    "Gemini Models\tWeekly Limit Remaining\t84%\t2026-12-13T00:00:00Z",
    "Claude / GPT Models\t5 Hour Limit Remaining\t0%\t1970-01-01T00:00:00Z",
    "Claude / GPT Models\tWeekly Limit Remaining\t45%\t2026-12-13T00:00:00Z",
  ].join("\n");

  const buckets = parseAgyUsageOutput(sample);
  assert.equal(buckets.length, 4);
  assert.deepEqual(buckets[0], {
    group: "Gemini Models",
    window: "5 Hour Limit Remaining",
    remainingPct: 100,
    resetsAt: "2026-12-06T20:00:00Z",
  });
  assert.equal(buckets[2].remainingPct, 0);
  assert.equal(buckets[2].resetsAt, null);

  // Only Claude/GPT 5h is 0%, Gemini is still 84%/100% => NOT globally zero
  assert.equal(hasZeroPrimaryQuota(buckets), false);

  // When every group hits 0% => globally zero
  assert.equal(
    hasZeroPrimaryQuota([
      { group: "Gemini Models", window: "5 Hour Limit Remaining", remainingPct: 0, resetsAt: null },
      { group: "Claude / GPT Models", window: "5 Hour Limit Remaining", remainingPct: 0, resetsAt: null },
    ]),
    true,
  );

  // The pool serves Gemini only: Gemini at 0% exhausts the account even if Claude/GPT has quota left
  assert.equal(
    hasZeroPrimaryQuota([
      { group: "Gemini Models", window: "Five Hour Limit Remaining", remainingPct: 0, resetsAt: null },
      { group: "Gemini Models", window: "Weekly Limit Remaining", remainingPct: 40, resetsAt: null },
      { group: "Claude and GPT models", window: "Five Hour Limit Remaining", remainingPct: 100, resetsAt: null },
    ]),
    true,
  );

  // Without a Gemini group, every reported group still counts
  assert.equal(
    hasZeroPrimaryQuota([
      { group: "Models", window: "Five Hour Limit Remaining", remainingPct: 0, resetsAt: null },
      { group: "Other", window: "Five Hour Limit Remaining", remainingPct: 10, resetsAt: null },
    ]),
    false,
  );
});

test("parseAgyLogEmail reads the signed-in account from agy log lines", () => {
  const log = [
    "I1208 23:07:57.990553  157 keyring.go:64] keyringAuth: loaded token, expired=false",
    "I1208 23:07:57.990606    1 server_oauth.go:221] applyAuthResult: email=first@example.com, authMethod=consumer, quotaProject=",
    "I1208 23:07:57.990613    1 server_oauth.go:226] OAuth: authenticated successfully as second@example.org",
  ].join("\n");
  assert.equal(parseAgyLogEmail(log), "second@example.org");
  assert.equal(parseAgyLogEmail("W cache.go:269] error getting token source: You are not logged into Antigravity."), null);
  assert.equal(parseAgyLogEmail(""), null);
});

test("isAgyQuotaError and isAccountQuotaExhausted detect quota limits accurately", () => {
  assert.equal(isAgyQuotaError({ code: 429, message: "Too Many Requests" }), true);
  assert.equal(isAgyQuotaError({ code: -32011, message: "Usage quota reached" }), true);
  assert.equal(isAgyQuotaError("RESOURCE_EXHAUSTED: five hour limit reached"), true);
  assert.equal(isAgyQuotaError({ code: -32603, message: "network timeout" }), false);

  const now = Date.parse("2026-12-06T16:00:00Z");
  assert.equal(
    isAccountQuotaExhausted({ quotaExhaustedUntil: "2026-12-06T16:15:00Z" }, now),
    true,
  );
  assert.equal(
    isAccountQuotaExhausted({ quotaExhaustedUntil: "2026-12-06T15:55:00Z" }, now),
    false,
  );
  assert.equal(isAccountQuotaExhausted({ quotaExhaustedUntil: null }, now), false);
});

test("createAgyAccountPool performs round-robin rotation, thread pinning, quota skip, and account controls", async () => {
  const tmp = makeTempDir("agy-pool-unit-");
  try {
    const poolDir = path.join(tmp, "pool");
    const homeDir = path.join(tmp, "home");
    mkdirSync(poolDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const seedState = {
      version: 1,
      initialized: true,
      cursor: 0,
      accounts: [
        {
          id: "account-1",
          label: "Ultra 1",
          enabled: true,
          useSystemHome: true,
          status: "signed_in",
          email: null,
          lastUsedAt: null,
          lastCheckedAt: null,
          quotaExhaustedUntil: null,
          quotaError: null,
          quotas: [{ group: "Gemini Models", window: "5 Hour", remainingPct: 100, resetsAt: null }],
        },
        {
          id: "account-2",
          label: "Ultra 2",
          enabled: true,
          useSystemHome: false,
          status: "signed_in",
          email: null,
          lastUsedAt: null,
          lastCheckedAt: null,
          quotaExhaustedUntil: null,
          quotaError: null,
          quotas: [{ group: "Gemini Models", window: "5 Hour", remainingPct: 90, resetsAt: null }],
        },
        {
          id: "account-3",
          label: "Ultra 3 (paused)",
          enabled: false,
          useSystemHome: false,
          status: "signed_in",
          email: null,
          lastUsedAt: null,
          lastCheckedAt: null,
          quotaExhaustedUntil: null,
          quotaError: null,
          quotas: [],
        },
      ],
      threadAccounts: {},
      sessionAccounts: {},
    };
    writeFileSync(path.join(poolDir, "pool.json"), JSON.stringify(seedState, null, 2));

    const pool = createAgyAccountPool({
      poolDir,
      homeDir,
      findAgyBinary: () => "/usr/local/bin/agy",
      findWrapperBinary: () => null,
    });

    const baseSpec = { command: "agy", args: ["acp", "--stdio"], env: {} };

    // Thread A -> account-1 (system home)
    const sA1 = pool.resolveLaunchSpec(baseSpec, { threadId: "thr_a" });
    assert.equal(sA1.env.BB_AGY_ACCOUNT_ID, "account-1");
    assert.equal(sA1.env.HOME, homeDir);

    // Thread B -> account-2 (isolated shadow home)
    const sB1 = pool.resolveLaunchSpec(baseSpec, { threadId: "thr_b" });
    assert.equal(sB1.env.BB_AGY_ACCOUNT_ID, "account-2");
    assert.notEqual(sB1.env.HOME, homeDir);
    assert.equal(sB1.env.GEMINI_HOME, undefined);

    // Thread A follow-up stays pinned to account-1
    const sA2 = pool.resolveLaunchSpec(baseSpec, { threadId: "thr_a" });
    assert.equal(sA2.env.BB_AGY_ACCOUNT_ID, "account-1");

    // Thread C skips paused account-3 and wraps back to account-1
    const sC1 = pool.resolveLaunchSpec(baseSpec, { threadId: "thr_c" });
    assert.equal(sC1.env.BB_AGY_ACCOUNT_ID, "account-1");

    // Make account-2 explicitly next in rotation
    let status = await pool.updateAccount({ id: "account-2", makeNext: true });
    assert.equal(status.accounts.find((a) => a.id === "account-2")?.isNextInRotation, true);

    // Enable account-3, pause account-2 -> next new thread should land on account-3
    await pool.updateAccount({ id: "account-3", enabled: true });
    await pool.updateAccount({ id: "account-2", enabled: false });
    const sD1 = pool.resolveLaunchSpec(baseSpec, { threadId: "thr_d" });
    assert.equal(sD1.env.BB_AGY_ACCOUNT_ID, "account-3");

    // Remove account-3 cleans up its thread bindings
    status = await pool.removeAccount("account-3");
    assert.equal(status.accounts.some((a) => a.id === "account-3"), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("isolated slots get per-OS environment: file token storage on Linux and Windows, USERPROFILE/AppData on Windows", async () => {
  for (const platform of ["linux", "win32"]) {
    const tmp = makeTempDir(`agy-env-${platform}-`);
    try {
      const homeDir = path.join(tmp, "home");
      const poolDir = path.join(tmp, "pool");
      mkdirSync(homeDir, { recursive: true });
      mkdirSync(poolDir, { recursive: true });
      writeFileSync(
        path.join(poolDir, "pool.json"),
        JSON.stringify({
          version: 1,
          initialized: true,
          cursor: 0,
          accounts: [
            { id: "account-1", label: "Main", enabled: true, useSystemHome: true, status: "signed_in", quotas: [] },
            { id: "account-2", label: "Work", enabled: true, useSystemHome: false, status: "signed_in", quotas: [] },
          ],
          threadAccounts: {},
          sessionAccounts: {},
        }),
      );
      const pool = createAgyAccountPool({
        poolDir,
        homeDir,
        findAgyBinary: () => null,
        findWrapperBinary: () => null,
        platform,
      });
      const spec = { command: "agy", args: ["acp", "--stdio"], env: {} };
      const system = pool.resolveLaunchSpec(spec, { threadId: "thr_sys" });
      assert.equal(system.env.BB_AGY_ACCOUNT_ID, "account-1");
      assert.equal(system.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
      assert.equal(system.env.USERPROFILE, undefined);

      const isolated = pool.resolveLaunchSpec(spec, { threadId: "thr_iso" });
      const slotHome = path.join(poolDir, "accounts", "account-2", "home");
      assert.equal(isolated.env.BB_AGY_ACCOUNT_ID, "account-2");
      assert.equal(isolated.env.HOME, slotHome);
      assert.equal(isolated.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
      assert.equal(typeof JSON.parse(isolated.env.BB_AGY_REAL_ENV), "object");
      if (platform === "win32") {
        assert.equal(isolated.env.USERPROFILE, slotHome);
        assert.equal(isolated.env.APPDATA, path.join(slotHome, "AppData", "Roaming"));
        assert.equal(isolated.env.LOCALAPPDATA, path.join(slotHome, "AppData", "Local"));
        assert.equal(isolated.env.XDG_CONFIG_HOME, undefined);
      } else {
        assert.equal(isolated.env.XDG_CONFIG_HOME, path.join(slotHome, ".config"));
        assert.equal(isolated.env.XDG_DATA_HOME, path.join(slotHome, ".local", "share"));
        assert.equal(isolated.env.USERPROFILE, undefined);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

function makeFakeRealHome(root) {
  const real = path.join(root, "real-home");
  const cli = path.join(real, ".gemini", "antigravity-cli");
  mkdirSync(path.join(cli, "conversations"), { recursive: true });
  mkdirSync(path.join(real, ".gemini", "skills", "demo"), { recursive: true });
  mkdirSync(path.join(real, "workspace", "project"), { recursive: true });
  writeFileSync(path.join(cli, "antigravity-oauth-token"), "REAL-TOKEN");
  writeFileSync(path.join(cli, "settings.json"), '{"shared":true}');
  writeFileSync(path.join(cli, "conversations", "c1.json"), "conversation");
  writeFileSync(path.join(real, "workspace", "project", "keep.txt"), "keep");
  writeFileSync(path.join(real, ".gitconfig"), "[user]\nname = Test\n");
  if (process.platform === "win32") {
    mkdirSync(path.join(real, "AppData", "Roaming", "antigravity"), { recursive: true });
    mkdirSync(path.join(real, "AppData", "Roaming", "OtherApp"), { recursive: true });
    mkdirSync(path.join(real, "AppData", "Local", "agy", "bin"), { recursive: true });
    writeFileSync(path.join(real, "AppData", "Roaming", "antigravity", "real.txt"), "real");
  }
  return real;
}

// On macOS the sign-in lives in the slot's own keychain, so `.gemini` is linked whole (covered by the macOS test).
// On Linux and Windows agy keeps it in .gemini/antigravity-cli/antigravity-oauth-token, which must stay per slot.
test("file-token slots share .gemini but keep their own sign-in file (Linux and Windows layout)", () => {
  const platforms = process.platform === "darwin" ? ["linux"] : [process.platform];
  for (const platform of platforms) {
    const tmp = makeTempDir("agy-slot-gemini-");
    try {
      const real = makeFakeRealHome(tmp);
      const poolDir = path.join(tmp, "pool");
      const realCli = path.join(real, ".gemini", "antigravity-cli");

      // An older plugin version linked the whole .gemini: the slot must migrate without touching the target.
      const oldSlot = path.join(poolDir, "accounts", "account-2", "home");
      mkdirSync(oldSlot, { recursive: true });
      symlinkSync(path.join(real, ".gemini"), path.join(oldSlot, ".gemini"), platform === "win32" ? "junction" : undefined);

      const slotHome = ensureSlotShadowHome(poolDir, "account-2", real, platform);
      const slotGemini = path.join(slotHome, ".gemini");
      const slotCli = path.join(slotGemini, "antigravity-cli");

      assert.equal(lstatSync(slotGemini).isSymbolicLink(), false);
      assert.equal(lstatSync(slotCli).isSymbolicLink(), false);
      assert.equal(readFileSync(path.join(realCli, "antigravity-oauth-token"), "utf8"), "REAL-TOKEN");
      assert.equal(existsSync(path.join(slotCli, "antigravity-oauth-token")), false);

      // Shared: skills, conversations, settings, workspace, dotfiles
      assert.equal(realpathSync(path.join(slotGemini, "skills")), realpathSync(path.join(real, ".gemini", "skills")));
      assert.equal(realpathSync(path.join(slotCli, "conversations")), realpathSync(path.join(realCli, "conversations")));
      assert.equal(readFileSync(path.join(slotCli, "conversations", "c1.json"), "utf8"), "conversation");
      assert.equal(readFileSync(path.join(slotCli, "settings.json"), "utf8"), '{"shared":true}');
      assert.equal(readFileSync(path.join(slotHome, "workspace", "project", "keep.txt"), "utf8"), "keep");
      assert.equal(readFileSync(path.join(slotHome, ".gitconfig"), "utf8"), "[user]\nname = Test\n");

      // A sign-in written in the slot never reaches the real home
      writeFileSync(path.join(slotCli, "antigravity-oauth-token"), "SLOT-TOKEN");
      assert.equal(readFileSync(path.join(realCli, "antigravity-oauth-token"), "utf8"), "REAL-TOKEN");
      // A conversation written through the slot is visible to every account
      writeFileSync(path.join(slotCli, "conversations", "c2.json"), "from slot");
      assert.equal(readFileSync(path.join(realCli, "conversations", "c2.json"), "utf8"), "from slot");

      if (platform === "win32") {
        const slotRoaming = path.join(slotHome, "AppData", "Roaming");
        assert.equal(lstatSync(path.join(slotRoaming, "antigravity")).isSymbolicLink(), false);
        assert.equal(existsSync(path.join(slotRoaming, "antigravity", "real.txt")), false);
        assert.equal(realpathSync(path.join(slotRoaming, "OtherApp")), realpathSync(path.join(real, "AppData", "Roaming", "OtherApp")));
        assert.ok(existsSync(path.join(slotHome, "AppData", "Local", "agy", "bin")));
      }

      // Removing the slot deletes only the slot, never what its links point to
      removeSlotDir(path.join(poolDir, "accounts", "account-2"));
      assert.equal(existsSync(path.join(poolDir, "accounts", "account-2")), false);
      assert.equal(readFileSync(path.join(realCli, "antigravity-oauth-token"), "utf8"), "REAL-TOKEN");
      assert.equal(readFileSync(path.join(realCli, "conversations", "c1.json"), "utf8"), "conversation");
      assert.equal(readFileSync(path.join(real, "workspace", "project", "keep.txt"), "utf8"), "keep");
      assert.equal(readFileSync(path.join(real, ".gitconfig"), "utf8"), "[user]\nname = Test\n");
      if (platform === "win32") {
        assert.equal(readFileSync(path.join(real, "AppData", "Roaming", "antigravity", "real.txt"), "utf8"), "real");
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("macOS slots link .gemini whole and isolate the keychain and security preferences", { skip: process.platform !== "darwin" }, () => {
  const tmp = makeTempDir("agy-shadow-home-");
  try {
    const fakeRealHome = path.join(tmp, "real-home");
    const poolDir = path.join(tmp, "pool");
    mkdirSync(path.join(fakeRealHome, ".gemini"), { recursive: true });
    mkdirSync(path.join(fakeRealHome, "Library", "Keychains"), { recursive: true });
    mkdirSync(path.join(fakeRealHome, "Library", "Preferences"), { recursive: true });
    mkdirSync(path.join(fakeRealHome, "Library", "Application Support", "antigravity"), {
      recursive: true,
    });
    mkdirSync(path.join(fakeRealHome, "Library", "Application Support", "OtherApp"), {
      recursive: true,
    });
    writeFileSync(path.join(fakeRealHome, ".gitconfig"), "[user]\nname = Test\n");
    writeFileSync(path.join(fakeRealHome, "Library", "Preferences", "com.apple.security.plist"), "real");
    writeFileSync(path.join(fakeRealHome, "Library", "Preferences", "com.example.other.plist"), "other");

    const slotHome = ensureSlotShadowHome(poolDir, "account-2", fakeRealHome);

    // Shared symlinks
    assert.equal(lstatSync(path.join(slotHome, ".gemini")).isSymbolicLink(), true);
    assert.equal(lstatSync(path.join(slotHome, ".gitconfig")).isSymbolicLink(), true);

    if (process.platform === "darwin") {
      // Isolated real directories (NOT symlinks to realHome)
      assert.equal(lstatSync(path.join(slotHome, "Library", "Keychains")).isSymbolicLink(), false);
      assert.equal(lstatSync(path.join(slotHome, "Library", "Preferences")).isSymbolicLink(), false);
      assert.equal(
        lstatSync(path.join(slotHome, "Library", "Application Support", "antigravity")).isSymbolicLink(),
        false,
      );
      // Other preferences and apps remain symlinked, but com.apple.security* is NOT symlinked
      assert.equal(
        existsSync(path.join(slotHome, "Library", "Preferences", "com.apple.security.plist")) &&
          lstatSync(path.join(slotHome, "Library", "Preferences", "com.apple.security.plist")).isSymbolicLink(),
        false,
      );
      assert.equal(
        lstatSync(path.join(slotHome, "Library", "Preferences", "com.example.other.plist")).isSymbolicLink(),
        true,
      );
      assert.equal(
        lstatSync(path.join(slotHome, "Library", "Application Support", "OtherApp")).isSymbolicLink(),
        true,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ensureMaterializedShim writes executable shim and performs transparent mid-turn failover", async () => {
  assert.ok(ACP_SHIM_SOURCE.startsWith("#!/usr/bin/env node\n"));

  const tmp = makeTempDir("agy-shim-e2e-");
  try {
    const poolDir = path.join(tmp, "pool");
    const homeDir = path.join(tmp, "home");
    mkdirSync(poolDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const shimPath = ensureMaterializedShim(poolDir);
    assert.equal(existsSync(shimPath), true);

    // Write pool.json with 2 accounts
    const acc2Home = path.join(poolDir, "accounts", "account-2", "home");
    mkdirSync(acc2Home, { recursive: true });
    writeFileSync(
      path.join(poolDir, "pool.json"),
      JSON.stringify(
        {
          version: 1,
          initialized: true,
          cursor: 1,
          accounts: [
            {
              id: "account-1",
              label: "Ultra 1",
              enabled: true,
              useSystemHome: true,
              status: "signed_in",
              email: null,
              lastUsedAt: null,
              lastCheckedAt: null,
              quotaExhaustedUntil: null,
              quotaError: null,
              quotas: [],
            },
            {
              id: "account-2",
              label: "Ultra 2",
              enabled: true,
              useSystemHome: false,
              status: "signed_in",
              email: null,
              lastUsedAt: null,
              lastCheckedAt: null,
              quotaExhaustedUntil: null,
              quotaError: null,
              quotas: [],
            },
          ],
          threadAccounts: { thr_failover: "account-1" },
          sessionAccounts: {},
        },
        null,
        2,
      ),
    );

    // Fake ACP binary: returns 429 quota error when HOME === homeDir (account-1), succeeds on account-2!
    const fakeAcp = path.join(tmp, "fake-acp.mjs");
    writeFileSync(
      fakeAcp,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const accountId = process.env.BB_AGY_ACCOUNT_ID || "unknown";
let loadedSession = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + "\\n");
    return;
  }
  if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_123" } }) + "\\n");
    return;
  }
  if (msg.method === "session/load") {
    loadedSession = msg.params?.sessionId;
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: loadedSession } }) + "\\n");
    return;
  }
  if (msg.method === "session/prompt") {
    if (accountId === "account-1") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32011, message: "RESOURCE_EXHAUSTED: 5 Hour Limit Remaining 0%" } }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", handledBy: accountId, loadedSession } }) + "\\n");
  }
});
`,
      "utf8",
    );
    chmodSync(fakeAcp, 0o755);

    const child = spawn(process.execPath, [shimPath, process.execPath, fakeAcp], {
      env: {
        ...process.env,
        HOME: homeDir,
        BB_AGY_REAL_HOME: homeDir,
        BB_AGY_POOL_DIR: poolDir,
        BB_AGY_ACCOUNT_ID: "account-1",
        BB_AGY_THREAD_ID: "thr_failover",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map();
    const waiters = new Map();
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined) {
          responses.set(msg.id, msg);
          const w = waiters.get(msg.id);
          if (w) {
            waiters.delete(msg.id);
            w(msg);
          }
        }
      }
    });

    const rpc = (id, method, params) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 5000);
        waiters.set(id, (msg) => {
          clearTimeout(t);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const initRes = await rpc(1, "initialize", { protocolVersion: 1 });
    assert.equal(initRes.result.protocolVersion, 1);

    const newRes = await rpc(2, "session/new", { cwd: tmp });
    assert.equal(newRes.result.sessionId, "sess_123");

    // Prompt hits quota error on account-1, transparently fails over to account-2 and succeeds!
    const promptRes = await rpc(3, "session/prompt", {
      sessionId: "sess_123",
      prompt: [{ type: "text", text: "Hello" }],
    });
    assert.equal(promptRes.error, undefined);
    assert.equal(promptRes.result.stopReason, "end_turn");
    assert.equal(promptRes.result.handledBy, "account-2");
    assert.equal(promptRes.result.loadedSession, "sess_123");

    // Verify pool.json recorded account-1 cooldown and moved thr_failover to account-2
    const updatedPool = JSON.parse(readFileSync(path.join(poolDir, "pool.json"), "utf8"));
    const acc1 = updatedPool.accounts.find((a) => a.id === "account-1");
    assert.ok(acc1.quotaExhaustedUntil);
    assert.equal(updatedPool.threadAccounts.thr_failover, "account-2");

    child.stdin.end();
    child.kill("SIGTERM");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
