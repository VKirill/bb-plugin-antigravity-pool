import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ANTIGRAVITY_ACP_DIALECT,
  ANTIGRAVITY_NATIVE_SKILL_ROOTS,
  ANTIGRAVITY_PERMISSION_CLI,
  withShimmedPermissionCli,
} from "../lib/provider-config.ts";
import { ensureMaterializedShim } from "../lib/shim-source.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("Antigravity provider config declares full parity (dialect, fork, permissions, nativeSkillRoots)", async () => {
  assert.equal(ANTIGRAVITY_ACP_DIALECT, "antigravity");
  assert.deepEqual(ANTIGRAVITY_PERMISSION_CLI, {
    full: ["--dangerously-skip-permissions"],
    insertAfterArgs: 1,
  });

  const expectedRoots = {
    user: [
      { path: ".gemini/config/skills" },
      { path: ".gemini/skills" },
      { path: ".agents/skills" },
    ],
    project: [
      { path: ".agents/skills", ancestors: true },
      { path: ".agent/skills", ancestors: true },
    ],
  };
  assert.deepEqual(ANTIGRAVITY_NATIVE_SKILL_ROOTS, expectedRoots);

  const distServerPath = path.join(repoRoot, "dist", "server.js");
  if (existsSync(distServerPath)) {
    const { agyPoolProvider } = await import(pathToFileURL(distServerPath).href);
    assert.equal(agyPoolProvider.experimental_bridgeOptions.acpDialect, "antigravity");
    assert.equal(agyPoolProvider.capabilities.fork, "tip");
    assert.equal(agyPoolProvider.capabilities.supportsManualCompaction, true);
    assert.equal(agyPoolProvider.capabilities.supportsNativeUserQuestion, false);
    assert.deepEqual(agyPoolProvider.capabilities.permissionModes, ["accept-edits", "full"]);
    assert.deepEqual(
      agyPoolProvider.experimental_bridgeOptions.acpLaunchSpec.permissionCli,
      ANTIGRAVITY_PERMISSION_CLI,
    );
    assert.deepEqual(agyPoolProvider.experimental_nativeSkillRoots, expectedRoots);
    assert.deepEqual(
      agyPoolProvider.experimental_bridgeOptions.acpLaunchSpec.nativeSkillRoots,
      expectedRoots,
    );
    assert.deepEqual(
      agyPoolProvider.models.fallback.map((m) => m.id),
      ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen"],
    );
    const heliumFallback = agyPoolProvider.models.fallback.find((m) => m.id === "gemini-helium");
    assert.equal(heliumFallback?.displayName, "Gemini Helium");
    assert.equal(heliumFallback?.defaultReasoningEffort, "high");
  } else {
    const serverSrc = readFileSync(path.join(repoRoot, "server.ts"), "utf8");
    assert.match(serverSrc, /acpDialect:\s*ANTIGRAVITY_ACP_DIALECT/);
    assert.match(serverSrc, /fork:\s*"tip"/);
    assert.match(serverSrc, /permissionCli:\s*ANTIGRAVITY_PERMISSION_CLI/);
    assert.match(serverSrc, /experimental_nativeSkillRoots:\s*ANTIGRAVITY_NATIVE_SKILL_ROOTS/);
  }
});

test("withShimmedPermissionCli shifts insertAfterArgs past shim and agent args", () => {
  assert.equal(withShimmedPermissionCli(undefined, 4), undefined);
  // Wrapper launch: [shimPath, wrapper, "--stdio"] -> insertAfterArgs = 3
  assert.deepEqual(withShimmedPermissionCli(ANTIGRAVITY_PERMISSION_CLI, 3), {
    full: ["--dangerously-skip-permissions"],
    insertAfterArgs: 3,
  });
  // Direct agy CLI launch: [shimPath, agy, "acp", "--stdio"] -> insertAfterArgs = 4
  assert.deepEqual(withShimmedPermissionCli(ANTIGRAVITY_PERMISSION_CLI, 4), {
    full: ["--dangerously-skip-permissions"],
    insertAfterArgs: 4,
  });
});

test("ACP bridge with antigravity dialect advertises elicitation, appends system prompt, passes full permission flag, and turns elicitation/create into a BB user_question", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agy-pool-parity-"));
  try {
    const fakeAcp = path.join(tmp, "fake-acp.mjs");
    writeFileSync(
      fakeAcp,
      `#!/usr/bin/env node
import readline from "node:readline";

const cliArgs = process.argv.slice(2);
let initClientCaps = null;
let sessionNewMeta = null;
let pendingElicitPromptId = null;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("close", () => process.exit(0));
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    initClientCaps = msg.params?.clientCapabilities ?? null;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { fork: {}, resume: {}, close: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/new") {
    sessionNewMeta = msg.params?._meta ?? null;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: "sess_parity_1" },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/prompt") {
    pendingElicitPromptId = msg.id;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: "elicit_1",
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Choose rollout order",
        requestedSchema: {
          type: "object",
          properties: {
            order: {
              type: "string",
              title: "Order",
              oneOf: [
                { const: "phased", title: "Phased" },
                { const: "all", title: "All at once" },
              ],
            },
          },
          required: ["order"],
        },
      },
    }) + "\\n");
    return;
  }
  if (msg.id === "elicit_1" && "result" in msg) {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_parity_1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              cliArgs,
              hasElicitationCap: Boolean(initClientCaps?.elicitation?.form),
              systemPromptAppend: sessionNewMeta?.antigravity?.systemPrompt?.append ?? null,
              elicitResult: msg.result,
            }),
          },
        },
      },
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: pendingElicitPromptId,
      result: { stopReason: "end_turn" },
    }) + "\\n");
  }
});
`,
      "utf8",
    );
    chmodSync(fakeAcp, 0o755);

    const shimPath = ensureMaterializedShim(path.join(tmp, "pool"));
    const sdkAcpUrl = pathToFileURL(
      path.join(
        repoRoot,
        "node_modules",
        "@get-bb",
        "plugin-sdk",
        "dist",
        "provider-bridge-acp.js",
      ),
    ).href;
    const distHostPath = path.join(repoRoot, "dist", "host.js");
    const runnerScript = existsSync(distHostPath)
      ? `
import readline from "node:readline";
import { createAgyPoolProviderBridge } from ${JSON.stringify(pathToFileURL(distHostPath).href)};
import { experimental_acpProviderBridge } from ${JSON.stringify(sdkAcpUrl)};
const bridge = createAgyPoolProviderBridge({ inner: experimental_acpProviderBridge });
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => bridge.handleLine(line));
rl.on("close", () => { bridge.onClose?.(); setTimeout(() => process.exit(0), 50); });
`
      : `
import readline from "node:readline";
import { experimental_acpProviderBridge } from ${JSON.stringify(sdkAcpUrl)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => experimental_acpProviderBridge.handleLine(line));
rl.on("close", () => { experimental_acpProviderBridge.onClose?.(); setTimeout(() => process.exit(0), 50); });
`;
    const runnerPath = path.join(tmp, "bridge-runner.mjs");
    writeFileSync(runnerPath, runnerScript, "utf8");

    const child = spawn(process.execPath, [runnerPath], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const received = [];
    let stderr = "";
    let buf = "";
    let waiters = [];
    const notifyWaiters = () => {
      const rest = [];
      for (const w of waiters) {
        if (w.pred(received)) w.resolve();
        else rest.push(w);
      }
      waiters = rest;
    };
    const waitFor = (pred, label) =>
      new Promise((resolve, reject) => {
        if (pred(received)) return resolve();
        const t = setTimeout(
          () =>
            reject(
              new Error(
                `Timeout waiting for ${label}; stderr=${stderr}; got=${JSON.stringify(received)}`,
              ),
            ),
          8000,
        );
        waiters.push({
          pred,
          resolve: () => {
            clearTimeout(t);
            resolve();
          },
        });
      });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          received.push(JSON.parse(line));
        } catch {}
      }
      notifyWaiters();
    });

    try {
      const send = (msg) =>
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

      send({
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, client: { name: "bb-test", version: "0.0.1" } },
      });
      await waitFor((msgs) => msgs.some((m) => m.id === 1), "initialize");

      const args = [shimPath, process.execPath, fakeAcp, "--stdio"];
      const providerOptions = {
        acpDialect: "antigravity",
        acpLaunchSpec: {
          displayName: "Antigravity Pool Test",
          command: process.execPath,
          args,
          env: {},
          permissionCli: {
            full: ["--dangerously-skip-permissions"],
            insertAfterArgs: args.length,
          },
        },
      };

      send({
        id: 2,
        method: "thread/start",
        params: {
          threadId: "thr_parity_1",
          cwd: repoRoot,
          instructionMode: "append",
          options: {
            model: "gemini-4-neon",
            serviceTier: "default",
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
            instructions: "BB system rules for Antigravity",
            providerOptions,
          },
          providerOptions,
        },
      });
      await waitFor((msgs) => msgs.some((m) => m.id === 2), "thread/start");
      const startRes = received.find((m) => m.id === 2);
      assert.equal(startRes.error, undefined, JSON.stringify(startRes));

      send({
        id: 3,
        method: "turn/start",
        params: {
          threadId: "thr_parity_1",
          providerThreadId: startRes.result.providerThreadId,
          clientRequestId: "creq_parity2345",
          input: [{ type: "text", text: "Ask me a question", mentions: [] }],
          options: {
            model: "gemini-4-neon",
            serviceTier: "default",
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
            providerOptions,
          },
        },
      });

      await waitFor(
        (msgs) =>
          msgs.some(
            (m) =>
              m.method === "interaction/request" &&
              m.params?.payload?.kind === "user_question",
          ),
        "interaction/request user_question",
      );
      const interactionReq = received.find(
        (m) =>
          m.method === "interaction/request" &&
          m.params?.payload?.kind === "user_question",
      );
      assert.equal(interactionReq.params.payload.questions.length, 1);
      assert.equal(interactionReq.params.payload.questions[0].id, "order");

      // Answer the BB user_question card
      send({
        id: interactionReq.id,
        result: {
          kind: "user_answer",
          answers: {
            order: { selected: ["phased"] },
          },
        },
      });

      const allDeltas = (msgs) =>
        msgs
          .filter((m) => m.method === "thread/delta")
          .flatMap((m) => m.params?.deltas ?? []);

      await waitFor(
        (msgs) =>
          allDeltas(msgs).some(
            (d) => d.kind === "turn.boundary" && d.status === "completed",
          ),
        "turn.boundary completed",
      );

      const turnRes = received.find((m) => m.id === 3);
      assert.equal(turnRes?.error, undefined, JSON.stringify(turnRes));

      const assistantText = allDeltas(received)
        .filter((d) => d.kind === "item.textDelta" && typeof d.text === "string")
        .map((d) => d.text)
        .join("");

      const reported = JSON.parse(assistantText);
      assert.ok(
        Array.isArray(reported.cliArgs) &&
          reported.cliArgs.includes("--dangerously-skip-permissions"),
        JSON.stringify(reported),
      );
      assert.equal(reported.hasElicitationCap, true);
      assert.match(reported.systemPromptAppend ?? "", /BB system rules for Antigravity/);
      assert.deepEqual(reported.elicitResult, {
        action: "accept",
        content: { order: "phased" },
      });
    } finally {
      child.stdin.end();
      if (child.exitCode === null) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            try { child.kill("SIGTERM"); } catch {}
          }, 250);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("acp-stdio-shim handles cold and live session/fork without corrupting parent sessionId", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agy-pool-fork-shim-"));
  try {
    const fakeAcp = path.join(tmp, "fake-fork-acp.mjs");
    writeFileSync(
      fakeAcp,
      `#!/usr/bin/env node
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("close", () => process.exit(0));
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_parent" } }) + "\\n");
  } else if (msg.method === "session/fork") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: "sess_forked_from_" + msg.params.sessionId },
    }) + "\\n");
  } else if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn", echoedSessionId: msg.params.sessionId },
    }) + "\\n");
  }
});
`,
      "utf8",
    );
    chmodSync(fakeAcp, 0o755);

    const shimPath = ensureMaterializedShim(path.join(tmp, "pool"));

    const runSession = async (requests) => {
      const proc = spawn(process.execPath, [shimPath, process.execPath, fakeAcp, "--stdio"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const out = [];
      let buf = "";
      proc.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) out.push(JSON.parse(line));
        }
      });
      const waitCount = (n) =>
        new Promise((resolve, reject) => {
          const started = Date.now();
          const tick = () => {
            if (out.length >= n) return resolve();
            if (Date.now() - started > 5000) {
              return reject(new Error(`Timed out waiting for ${n} responses; got ${JSON.stringify(out)}`));
            }
            setTimeout(tick, 15);
          };
          tick();
        });
      try {
        for (let i = 0; i < requests.length; i += 1) {
          proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...requests[i] })}\n`);
          await waitCount(i + 1);
        }
        return out;
      } finally {
        proc.stdin.end();
        if (proc.exitCode === null) {
          await new Promise((resolve) => {
            const timer = setTimeout(() => {
              try { proc.kill("SIGTERM"); } catch {}
            }, 250);
            proc.once("exit", () => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
      }
    };

    // 1. Live-source fork: parent owns sess_parent, forks a child, then keeps prompting sess_parent
    const liveOut = await runSession([
      { id: 1, method: "initialize", params: { protocolVersion: 1 } },
      { id: 2, method: "session/new", params: { cwd: tmp, mcpServers: [] } },
      { id: 3, method: "session/fork", params: { sessionId: "sess_parent", cwd: tmp, mcpServers: [] } },
      { id: 4, method: "session/prompt", params: { sessionId: "sess_parent", prompt: [] } },
    ]);
    assert.equal(liveOut[2].result.sessionId, "sess_forked_from_sess_parent");
    assert.equal(liveOut[3].result.echoedSessionId, "sess_parent");

    // 2. Cold fork: shim starts directly with session/fork and owns the returned sessionId
    const coldOut = await runSession([
      { id: 1, method: "initialize", params: { protocolVersion: 1 } },
      { id: 2, method: "session/fork", params: { sessionId: "sess_old", cwd: tmp, mcpServers: [] } },
      { id: 3, method: "session/prompt", params: { sessionId: "sess_forked_from_sess_old", prompt: [] } },
    ]);
    assert.equal(coldOut[1].result.sessionId, "sess_forked_from_sess_old");
    assert.equal(coldOut[2].result.echoedSessionId, "sess_forked_from_sess_old");
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("host provider bridge lists Gemini Helium and rewrites base Helium model ids to concrete ACP effort variants", async () => {
  const { AGY_POOL_MODELS, resolveAgyVariantModelId } = await import("../lib/model-catalog.ts");
  assert.deepEqual(
    AGY_POOL_MODELS.map((m) => m.id),
    ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen"],
  );
  assert.equal(resolveAgyVariantModelId("gemini-helium"), "gemini-helium-high");
  assert.equal(resolveAgyVariantModelId("gemini-helium", "xhigh"), "gemini-helium-xhigh");

  const distHostPath = path.join(repoRoot, "dist", "host.js");
  if (!existsSync(distHostPath)) return;

  const { createAgyPoolProviderBridge } = await import(pathToFileURL(distHostPath).href);
  const forwarded = [];
  const inner = {
    handleLine(line) {
      forwarded.push(JSON.parse(line));
    },
  };
  const bridge = createAgyPoolProviderBridge({ inner });

  const captured = [];
  const origWrite = process.stdout.write;
  process.stdout.write = ((chunk) => {
    if (typeof chunk === "string") captured.push(chunk);
    return true;
  });
  try {
    bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id: "ml-1", method: "model/list", params: {} }));
  } finally {
    process.stdout.write = origWrite;
  }

  assert.equal(captured.length, 1);
  const listRes = JSON.parse(captured[0]);
  assert.deepEqual(
    listRes.result.models.map((m) => m.id),
    ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen"],
  );

  bridge.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "ts-1",
      method: "thread/start",
      params: {
        threadId: "thr_helium_1",
        options: { model: "gemini-helium" },
      },
    }),
  );
  bridge.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "turn-1",
      method: "turn/start",
      params: {
        threadId: "thr_helium_1",
        options: { model: "gemini-helium", reasoningLevel: "xhigh" },
      },
    }),
  );

  assert.equal(forwarded.length, 2);
  assert.equal(forwarded[0].params.options.model, "gemini-helium-high");
  assert.equal(forwarded[1].params.options.model, "gemini-helium-xhigh");
});
