import type { BbPluginApi, PluginProviderDeclaration } from "@get-bb/plugin-sdk";
import {
  hostContract,
  rpcContract,
  type HostEntry,
  type HostStatus,
} from "./contract.js";

export { rpcContract } from "./contract.js";

export const AGY_POOL_PROVIDER_ID = "antigravity-pool";

export const agyPoolProvider = {
  id: AGY_POOL_PROVIDER_ID,
  displayName: "Antigravity Pool",
  icon: "./icons/antigravity-pool.svg",
  family: "acp",
  experimental_visibility: "installed",
  maintenance: {
    health: true,
    usage: false,
    installation: false,
  },
  experimental_bridgeOptions: {
    acpLaunchSpec: {
      displayName: "Antigravity Pool",
      command: "agy_acp_server.par",
      args: ["--stdio"],
      env: {},
    },
    acpDialect: "generic",
  },
  capabilities: {
    supportsServiceTier: false,
    supportsNativeUserQuestion: false,
    fork: "none",
    supportsManualCompaction: false,
    supportsThreadArchive: false,
    supportsThreadRename: false,
    permissionModes: ["accept-edits", "auto", "full"],
    reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
  },
  reasoningLevels: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
    { id: "max", label: "Max" },
  ],
  composerActions: [],
  strings: {
    signInHint:
      "Add or sign in to Antigravity Ultra accounts in Settings → Plugins → Antigravity Pool (or run `bb agy-pool login`).",
    expiredHint:
      "Re-authenticate your Antigravity account in Settings → Plugins → Antigravity Pool (or run `bb agy-pool login`).",
    installUrl: "https://antigravity.google/docs/getting-started",
  },
  models: {
    scope: "host",
    fallback: [
      {
        id: "gemini-4-neon-high",
        displayName: "Gemini 4 Neon (High)",
        description: "Google Antigravity — Gemini 4 Neon High.",
        isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High", description: "High reasoning effort" }],
        defaultReasoningEffort: "high",
      },
      {
        id: "gemini-4-carbon-high",
        displayName: "Gemini 4 Carbon (High)",
        description: "Google Antigravity — Gemini 4 Carbon High.",
        isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High", description: "High reasoning effort" }],
        defaultReasoningEffort: "high",
      },
      {
        id: "gemini-4-hydrogen-high",
        displayName: "Gemini 4 Hydrogen (High)",
        description: "Google Antigravity — Gemini 4 Hydrogen High.",
        isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High", description: "High reasoning effort" }],
        defaultReasoningEffort: "high",
      },
      {
        id: "claude-opus-5-5-high",
        displayName: "Claude Opus 5.5 (High)",
        description: "Anthropic Claude Opus 5.5 via Antigravity.",
        isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High", description: "High reasoning effort" }],
        defaultReasoningEffort: "high",
      },
      {
        id: "claude-sonnet-5-5-high",
        displayName: "Claude Sonnet 5.5 (High)",
        description: "Anthropic Claude Sonnet 5.5 via Antigravity.",
        isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High", description: "High reasoning effort" }],
        defaultReasoningEffort: "high",
      },
    ],
  },
} satisfies PluginProviderDeclaration;

function formatHostStatusText(entries: HostEntry[]): string {
  const lines: string[] = [];
  for (const h of entries) {
    lines.push(`Host: ${h.name} (${h.hostId}) — ${h.connected ? "connected" : "offline"}`);
    if (h.error) {
      lines.push(`  Error: ${h.error}`);
      continue;
    }
    if (!h.status) {
      lines.push("  No status available.");
      continue;
    }
    const st = h.status;
    lines.push(
      `  Antigravity CLI: ${st.agyFound ? st.agyPath : "not found"}${st.wrapperPath ? ` · wrapper: ${st.wrapperPath}` : ""}`,
    );
    lines.push(`  Pool directory: ${st.poolDir} · Threads assigned: ${st.totalAssignedThreads}`);
    if (st.accounts.length === 0) {
      lines.push("  Accounts: none (run `bb agy-pool import` or `bb agy-pool login`)");
    } else {
      lines.push(`  Accounts (${st.accounts.length}):`);
      for (const acc of st.accounts) {
        const flags = [
          acc.status,
          acc.enabled ? "enabled" : "paused",
          ...(acc.useSystemHome ? ["system-cli"] : ["isolated"]),
          ...(acc.quotaExhaustedUntil ? [`QUOTA LIMIT until ${acc.quotaExhaustedUntil}`] : []),
          ...(acc.isNextInRotation ? ["NEXT"] : []),
        ].join(", ");
        const quotaSummary =
          acc.quotas.length > 0
            ? acc.quotas.map((q) => `${q.group} ${q.window}: ${q.remainingPct}%`).join(" | ")
            : "";
        lines.push(
          `    - ${acc.id} (${acc.label}) [${flags}] · threads: ${acc.assignedThreads}${quotaSummary ? `\n      quotas: ${quotaSummary}` : ""}`,
        );
      }
    }
    if (st.pendingAuth) {
      lines.push(`  Pending sign-in (${st.pendingAuth.accountId}): ${st.pendingAuth.authUrl}`);
      lines.push(`  Complete with: bb agy-pool code <CODE_OR_URL> --host ${h.hostId}`);
    }
    for (const problem of st.problems) {
      lines.push(`  Problem: ${problem}`);
    }
  }
  return lines.join("\n");
}

function parseCliFlags(argv: string[]): {
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

export default function plugin(bb: BbPluginApi): void {
  bb.providers.register(agyPoolProvider);
  const host = bb.hosts.experimental_client({ contract: hostContract });

  async function collectHosts(
    filterHostId?: string,
    override?: { hostId: string; status: HostStatus },
  ): Promise<HostEntry[]> {
    const listed = await bb.sdk.hosts.list();
    const rows = listed.filter((h) => !filterHostId || h.id === filterHostId);
    return Promise.all(
      rows.map(async (h): Promise<HostEntry> => {
        const connected = h.status === "connected";
        if (!connected) {
          return { hostId: h.id, name: h.name || h.id, connected, status: null, error: null };
        }
        if (override && override.hostId === h.id) {
          return { hostId: h.id, name: h.name || h.id, connected, status: override.status, error: null };
        }
        try {
          const status = await host.call("status", {}, { hostId: h.id });
          return { hostId: h.id, name: h.name || h.id, connected, status, error: null };
        } catch (e) {
          return {
            hostId: h.id,
            name: h.name || h.id,
            connected,
            status: null,
            error: e instanceof Error ? e.message : String(e),
          };
        }
      }),
    );
  }

  async function resolveDefaultHostId(explicitHostId?: string): Promise<string> {
    if (explicitHostId) return explicitHostId;
    const listed = await bb.sdk.hosts.list();
    // Prefer a connected host that has `agy` installed
    const entries = await collectHosts();
    const withAgy = entries.find((e) => e.connected && e.status?.agyFound);
    if (withAgy) return withAgy.hostId;
    const connected = listed.find((h) => h.status === "connected");
    if (!connected) throw new Error("No connected BB host found.");
    return connected.id;
  }

  bb.rpc.register(rpcContract, {
    async hosts({ hostId }) {
      return { hosts: await collectHosts(hostId) };
    },
    async checkAccounts({ hostId, id }) {
      const status = await host.call("checkAccounts", { ...(id ? { id } : {}) }, { hostId });
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async importCliAccount({ hostId, label }) {
      const status = await host.call("importCliAccount", { ...(label ? { label } : {}) }, { hostId });
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async startCodeLogin({ hostId, id, label }) {
      const status = await host.call(
        "startCodeLogin",
        { ...(id ? { id } : {}), ...(label ? { label } : {}) },
        { hostId },
      );
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async completeCodeLogin({ hostId, sessionId, code }) {
      const status = await host.call(
        "completeCodeLogin",
        { ...(sessionId ? { sessionId } : {}), code },
        { hostId },
      );
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async cancelCodeLogin({ hostId, sessionId }) {
      const status = await host.call(
        "cancelCodeLogin",
        { ...(sessionId ? { sessionId } : {}) },
        { hostId },
      );
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async updateAccount({ hostId, id, enabled, label, makeNext, clearQuota }) {
      const status = await host.call(
        "updateAccount",
        {
          id,
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(label ? { label } : {}),
          ...(typeof makeNext === "boolean" ? { makeNext } : {}),
          ...(typeof clearQuota === "boolean" ? { clearQuota } : {}),
        },
        { hostId },
      );
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
    async removeAccount({ hostId, id }) {
      const status = await host.call("removeAccount", { id }, { hostId });
      return { hosts: await collectHosts(undefined, { hostId, status }) };
    },
  });

  bb.cli.register({
    name: "agy-pool",
    summary: "Manage the Antigravity Ultra account pool and per-thread round-robin rotation",
    commands: [
      { name: "status", summary: "Show pooled Antigravity accounts and live quotas", usage: "bb agy-pool status [--host <id>]" },
      { name: "check", summary: "Refresh agy usage quotas across pooled accounts", usage: "bb agy-pool check [account-id] [--host <id>]" },
      { name: "import", summary: "Register the current system agy CLI account as account-1", usage: "bb agy-pool import [--label <name>] [--host <id>]" },
      { name: "login", summary: "Start Google OAuth login link for a new or existing pooled account", usage: "bb agy-pool login [--id <account-id>] [--label <name>] [--host <id>]" },
      { name: "code", summary: "Complete Google OAuth login with pasted code or callback URL", usage: "bb agy-pool code <code-or-url> [--host <id>]" },
      { name: "cancel", summary: "Cancel a pending OAuth login", usage: "bb agy-pool cancel [--host <id>]" },
      { name: "next", summary: "Make an account next in round-robin rotation", usage: "bb agy-pool next <account-id> [--host <id>]" },
      { name: "enable", summary: "Enable an account in rotation", usage: "bb agy-pool enable <account-id> [--host <id>]" },
      { name: "disable", summary: "Pause an account in rotation", usage: "bb agy-pool disable <account-id> [--host <id>]" },
      { name: "clear-quota", summary: "Clear temporary quota cooldown on an account", usage: "bb agy-pool clear-quota <account-id> [--host <id>]" },
      { name: "remove", summary: "Remove an account from the pool", usage: "bb agy-pool remove <account-id> [--host <id>]" },
    ],
    async run(argv) {
      const { positionals, flags } = parseCliFlags(argv);
      const sub = positionals[0] || "status";
      const explicitHost = typeof flags.host === "string" ? flags.host : undefined;
      const asJson = Boolean(flags.json);

      const render = (entries: HostEntry[]) => ({
        exitCode: 0,
        stdout: asJson ? JSON.stringify({ hosts: entries }, null, 2) : formatHostStatusText(entries),
      });

      try {
        if (sub === "status" || sub === "list" || sub === "accounts") {
          return render(await collectHosts(explicitHost));
        }

        const hostId = await resolveDefaultHostId(explicitHost);

        if (sub === "check") {
          const id = positionals[1];
          const status = await host.call("checkAccounts", { ...(id ? { id } : {}) }, { hostId });
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "import") {
          const label = typeof flags.label === "string" ? flags.label : undefined;
          const status = await host.call("importCliAccount", { ...(label ? { label } : {}) }, { hostId });
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "login") {
          const id = typeof flags.id === "string" ? flags.id : undefined;
          const label = typeof flags.label === "string" ? flags.label : undefined;
          const status = await host.call(
            "startCodeLogin",
            { ...(id ? { id } : {}), ...(label ? { label } : {}) },
            { hostId },
          );
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "code") {
          const code = positionals[1];
          if (!code) {
            return { exitCode: 1, stderr: "Usage: bb agy-pool code <code-or-url> [--host <id>]" };
          }
          const status = await host.call("completeCodeLogin", { code }, { hostId });
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "cancel") {
          const status = await host.call("cancelCodeLogin", {}, { hostId });
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "next" || sub === "enable" || sub === "disable" || sub === "clear-quota") {
          const id = positionals[1];
          if (!id) {
            return { exitCode: 1, stderr: `Usage: bb agy-pool ${sub} <account-id> [--host <id>]` };
          }
          const status = await host.call(
            "updateAccount",
            {
              id,
              ...(sub === "next" ? { makeNext: true } : {}),
              ...(sub === "enable" ? { enabled: true } : {}),
              ...(sub === "disable" ? { enabled: false } : {}),
              ...(sub === "clear-quota" ? { clearQuota: true } : {}),
            },
            { hostId },
          );
          return render(await collectHosts(hostId, { hostId, status }));
        }

        if (sub === "remove") {
          const id = positionals[1];
          if (!id) {
            return { exitCode: 1, stderr: "Usage: bb agy-pool remove <account-id> [--host <id>]" };
          }
          const status = await host.call("removeAccount", { id }, { hostId });
          return render(await collectHosts(hostId, { hostId, status }));
        }

        return { exitCode: 1, stderr: `Unknown command: ${sub}` };
      } catch (e) {
        return { exitCode: 1, stderr: e instanceof Error ? e.message : String(e) };
      }
    },
  });
}
