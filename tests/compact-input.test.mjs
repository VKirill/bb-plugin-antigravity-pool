import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { stripAgentOnlyForStandaloneCompact } from "../lib/compact-input.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const BUILTIN_COMPACT_MENTION = {
  start: 0,
  end: 8,
  resource: {
    kind: "command",
    trigger: "/",
    name: "compact",
    source: "command",
    origin: "builtin",
    label: "compact",
    argumentHint: null,
  },
};

const HINDSIGHT_AGENT_ONLY = {
  type: "text",
  text: '<hindsight-memory bank="vechkasov-main" source="auto-recall">\nNotes...\n</hindsight-memory>',
  mentions: [],
  visibility: "agent-only",
};

test("stripAgentOnlyForStandaloneCompact removes agent-only blocks from standalone builtin /compact", () => {
  const input = [
    { type: "text", text: "/compact", mentions: [BUILTIN_COMPACT_MENTION] },
    HINDSIGHT_AGENT_ONLY,
  ];
  const stripped = stripAgentOnlyForStandaloneCompact(input);
  assert.deepEqual(stripped, [input[0]]);

  // Also works with surrounding whitespace and multiple agent-only blocks
  const padded = [
    HINDSIGHT_AGENT_ONLY,
    {
      type: "text",
      text: "  /compact  ",
      mentions: [{ ...BUILTIN_COMPACT_MENTION, start: 2, end: 10 }],
    },
    { type: "text", text: "   ", mentions: [] },
    { type: "text", text: "<extra-context/>", mentions: [], visibility: "agent-only" },
  ];
  const strippedPadded = stripAgentOnlyForStandaloneCompact(padded);
  assert.deepEqual(strippedPadded, [padded[1], padded[2]]);
});

test("stripAgentOnlyForStandaloneCompact leaves non-standalone or clean inputs untouched", () => {
  // Clean /compact without agent-only items -> no rewrite needed
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      { type: "text", text: "/compact", mentions: [BUILTIN_COMPACT_MENTION] },
    ]),
    null,
  );

  // /compact with extra visible text -> keep agent-only items
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      {
        type: "text",
        text: "/compact keep database notes",
        mentions: [BUILTIN_COMPACT_MENTION],
      },
      HINDSIGHT_AGENT_ONLY,
    ]),
    null,
  );

  // /compact with visible attachment -> keep agent-only items
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      { type: "text", text: "/compact", mentions: [BUILTIN_COMPACT_MENTION] },
      { type: "localImage", path: "/tmp/shot.png" },
      HINDSIGHT_AGENT_ONLY,
    ]),
    null,
  );

  // Plain text "/compact" without builtin mention -> keep untouched
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      { type: "text", text: "/compact", mentions: [] },
      HINDSIGHT_AGENT_ONLY,
    ]),
    null,
  );

  // Non-builtin /compact mention -> keep untouched
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      {
        type: "text",
        text: "/compact",
        mentions: [
          {
            ...BUILTIN_COMPACT_MENTION,
            resource: { ...BUILTIN_COMPACT_MENTION.resource, origin: "user" },
          },
        ],
      },
      HINDSIGHT_AGENT_ONLY,
    ]),
    null,
  );

  // Regular user message + agent-only block -> keep untouched
  assert.equal(
    stripAgentOnlyForStandaloneCompact([
      { type: "text", text: "Explain this diff", mentions: [] },
      HINDSIGHT_AGENT_ONLY,
    ]),
    null,
  );
});

test("provider bridge routes /compact + agent-only hindsight block to native ACP compaction", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agy-pool-compact-"));
  try {
    const fakeAcp = path.join(tmp, "fake-acp.mjs");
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
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: "sess_compact_1" },
    }) + "\\n");
    return;
  }
  if (msg.method === "session/prompt") {
    const prompt = msg.params?.prompt;
    const isExactCompact =
      Array.isArray(prompt) &&
      prompt.length === 1 &&
      prompt[0]?.type === "text" &&
      prompt[0]?.text === "/compact";
    if (!isExactCompact) {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "Unexpected prompt: " + JSON.stringify(prompt) },
      }) + "\\n");
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" },
    }) + "\\n");
  }
});
`,
      "utf8",
    );
    chmodSync(fakeAcp, 0o755);

    const distHostPath = path.join(repoRoot, "dist", "host.js");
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
    const compactHelperUrl = pathToFileURL(
      path.join(repoRoot, "lib", "compact-input.ts"),
    ).href;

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
import { stripAgentOnlyForStandaloneCompact } from ${JSON.stringify(compactHelperUrl)};
import { experimental_acpProviderBridge } from ${JSON.stringify(sdkAcpUrl)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const parsed = JSON.parse(line);
  if (parsed.method === "turn/start" && parsed.params) {
    const stripped = stripAgentOnlyForStandaloneCompact(parsed.params.input);
    if (stripped) {
      parsed.params.input = stripped;
      experimental_acpProviderBridge.handleLine(JSON.stringify(parsed));
      return;
    }
  }
  experimental_acpProviderBridge.handleLine(line);
});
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
          5000,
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
      const initRes = received.find((m) => m.id === 1);
      assert.equal(initRes.error, undefined, JSON.stringify(initRes));

      send({
        id: 2,
        method: "thread/start",
        params: {
          threadId: "thr_compact_test",
          cwd: repoRoot,
          instructions: "System instructions that must NOT prepend /compact",
          instructionMode: "append",
          options: {
            model: "gemini-4-neon",
            serviceTier: "default",
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
            providerOptions: {
              acpLaunchSpec: {
                displayName: "Fake ACP",
                command: process.execPath,
                args: [fakeAcp],
                env: {},
              },
              acpDialect: "generic",
            },
          },
        },
      });
      await waitFor((msgs) => msgs.some((m) => m.id === 2), "thread/start");
      const startRes = received.find((m) => m.id === 2);
      assert.equal(startRes.error, undefined, JSON.stringify(startRes));

      send({
        id: 3,
        method: "turn/start",
        params: {
          threadId: "thr_compact_test",
          providerThreadId: "sess_compact_1",
          clientRequestId: "creq_23456789ab",
          input: [
            { type: "text", text: "/compact", mentions: [BUILTIN_COMPACT_MENTION] },
            HINDSIGHT_AGENT_ONLY,
          ],
          options: {
            model: "gemini-4-neon",
            serviceTier: "default",
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
          },
        },
      });

      const allDeltas = (msgs) =>
        msgs
          .filter((m) => m.method === "thread/delta")
          .flatMap((m) => m.params?.deltas ?? []);

      await waitFor(
        (msgs) =>
          msgs.some((m) => m.id === 3) &&
          allDeltas(msgs).some((d) => d.kind === "turn.boundary"),
        "compaction turn.boundary",
      );
      const turnRes = received.find((m) => m.id === 3);
      assert.equal(turnRes?.error, undefined, JSON.stringify(turnRes));

      const deltas = allDeltas(received);
      assert.ok(
        deltas.some((d) => d.kind === "item.open" && d.item?.type === "compaction"),
        `expected compaction item.open; deltas=${JSON.stringify(deltas)}`,
      );
      assert.ok(
        deltas.some((d) => d.kind === "context.compacted"),
        `expected context.compacted; deltas=${JSON.stringify(deltas)}`,
      );
      const boundary = deltas.find((d) => d.kind === "turn.boundary");
      assert.equal(boundary?.status, "completed");

      send({ id: 4, method: "thread/stop", params: { threadId: "thr_compact_test" } });
      await waitFor((msgs) => msgs.some((m) => m.id === 4), "thread/stop");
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
