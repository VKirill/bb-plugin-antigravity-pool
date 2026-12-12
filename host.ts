import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  experimental_defineProviderBridge,
  hostDaemonAcpLaunchSpecSchema,
  type ProviderBridgeEntry,
} from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { hostContract } from "./contract.js";
import {
  createAgyAccountPool,
  type AgyAccountPool,
  type AgyAcpLaunchSpec,
  type PoolRequestContext,
} from "./lib/account-pool.js";
import { localizeAgyLaunchSpec } from "./lib/host-launch-spec.js";
import { AGY_POOL_MODELS, resolveAgyVariantModelId } from "./lib/model-catalog.js";
import {
  stripAgentOnlyForStandaloneCompact,
  type PromptInputItem,
} from "./lib/compact-input.js";

const VK_REQUIRED_SESSION_POLICY_CAPABILITY = "experimental_vkRequiredSessionPolicy";

interface SkillRootWire {
  id: string;
  path: string;
  skills: Array<{ name: string; description?: string }>;
}

interface JsonRpcRequestMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: {
    cwd?: string;
    threadId?: string;
    providerThreadId?: string;
    sourceProviderThreadId?: string;
    providerOptions?: Record<string, unknown>;
    options?: {
      model?: string;
      reasoningLevel?: string;
      providerOptions?: Record<string, unknown>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
}

const SESSION_METHODS = new Set(["thread/start", "thread/resume", "thread/fork"]);
const MODEL_OPTION_METHODS = new Set(["thread/start", "thread/resume", "thread/fork", "turn/start"]);

function deniedBbSkills(providerOptions: Record<string, unknown> | undefined): Set<string> {
  const policy = providerOptions?.["vkSessionPolicy"];
  const denied =
    policy && typeof policy === "object"
      ? (policy as { bbSkillsDenied?: unknown }).bbSkillsDenied
      : undefined;
  return new Set(
    Array.isArray(denied) ? denied.filter((name): name is string => typeof name === "string") : [],
  );
}

function captureStdout(rewrite: (line: string) => string | null, run: () => void): void {
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const out = typeof chunk === "string" ? rewrite(chunk) : chunk;
    if (out === null) return true;
    return (write as (...args: unknown[]) => boolean).call(process.stdout, out, ...rest);
  }) as typeof process.stdout.write;
  try {
    run();
  } finally {
    process.stdout.write = write;
  }
}

function lineId(line: string): unknown {
  try {
    return (JSON.parse(line) as { id?: unknown }).id;
  } catch {
    return undefined;
  }
}

function decodeLaunchSpec(
  providerOptions: Record<string, unknown> | undefined,
): AgyAcpLaunchSpec | null {
  const parsed = hostDaemonAcpLaunchSpecSchema.safeParse(providerOptions?.["acpLaunchSpec"]);
  return parsed.success ? parsed.data : null;
}

export function createAgyPoolProviderBridge(deps: {
  inner: ProviderBridgeEntry;
  localizeLaunchSpec?: (spec: AgyAcpLaunchSpec) => AgyAcpLaunchSpec;
  pool?: Pick<AgyAccountPool, "resolveLaunchSpec">;
}) {
  const { inner, localizeLaunchSpec: localize, pool } = deps;
  let skillRoots: SkillRootWire[] | null = null;
  let synthetic = 0;

  function forwardInitialize(request: JsonRpcRequestMessage, line: string): void {
    captureStdout(
      (out) => {
        if (lineId(out) !== request.id) return out;
        try {
          const message = JSON.parse(out) as { result?: { capabilities?: Record<string, unknown> } };
          if (!message.result?.capabilities) return out;
          message.result.capabilities[VK_REQUIRED_SESSION_POLICY_CAPABILITY] = 1;
          return `${JSON.stringify(message)}\n`;
        } catch {
          return out;
        }
      },
      () => inner.handleLine(line),
    );
  }

  function forwardSession(
    line: string,
    providerOptions: Record<string, unknown> | undefined,
  ): void {
    const denied = deniedBbSkills(providerOptions);
    if (denied.size === 0 || !skillRoots) {
      inner.handleLine(line);
      return;
    }
    const filtered = skillRoots.map((root) => ({
      ...root,
      skills: root.skills.filter((skill) => !denied.has(skill.name)),
    }));
    const ids = new Set([`agy-pool-vk-skills-${++synthetic}`, `agy-pool-vk-skills-${++synthetic}`]);
    const [narrowId, restoreId] = [...ids];
    const configure = (id: string, roots: SkillRootWire[]) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "skills/configure", params: { roots } });
    captureStdout(
      (out) => (ids.has(lineId(out) as string) ? null : out),
      () => {
        inner.handleLine(configure(narrowId!, filtered));
        inner.handleLine(line);
        inner.handleLine(configure(restoreId!, skillRoots!));
      },
    );
  }

  function localizeRequest(
    request: JsonRpcRequestMessage,
    line: string,
  ): { request: JsonRpcRequestMessage; line: string } {
    if (!request.params) {
      return { request, line };
    }
    const params = request.params;
    const poolContext: PoolRequestContext = {
      method: request.method,
      threadId: typeof params.threadId === "string" ? params.threadId : undefined,
      providerThreadId:
        typeof params.providerThreadId === "string" ? params.providerThreadId : undefined,
      sourceProviderThreadId:
        typeof params.sourceProviderThreadId === "string"
          ? params.sourceProviderThreadId
          : undefined,
    };

    let resolvedAccountEnv: Record<string, string> | null = null;
    let changed = false;

    const rewrite = (
      providerOptions: Record<string, unknown> | undefined,
    ): Record<string, unknown> | undefined => {
      const spec = decodeLaunchSpec(providerOptions);
      if (!providerOptions || !spec) return providerOptions;

      const localized = localize ? localize(spec) : spec;
      let nextSpec = localized;
      if (pool) {
        if (resolvedAccountEnv === null) {
          const pooled = pool.resolveLaunchSpec(localized, poolContext);
          resolvedAccountEnv = pooled.env;
          nextSpec = pooled;
        } else {
          nextSpec = {
            ...localized,
            env: { ...localized.env, ...resolvedAccountEnv },
          };
        }
      }
      if (
        nextSpec === spec ||
        (nextSpec.command === spec.command &&
          JSON.stringify(nextSpec.args) === JSON.stringify(spec.args) &&
          JSON.stringify(nextSpec.env) === JSON.stringify(spec.env) &&
          JSON.stringify(nextSpec.permissionCli) === JSON.stringify(spec.permissionCli))
      ) {
        return providerOptions;
      }
      changed = true;
      return { ...providerOptions, acpLaunchSpec: nextSpec };
    };

    const providerOptions = localize || pool ? rewrite(params.providerOptions) : params.providerOptions;
    const optionsProviderOptions =
      localize || pool ? rewrite(params.options?.providerOptions) : params.options?.providerOptions;

    let resolvedModel: string | undefined;
    if (
      request.method !== undefined &&
      MODEL_OPTION_METHODS.has(request.method) &&
      typeof params.options?.model === "string"
    ) {
      const nextModel = resolveAgyVariantModelId(
        params.options.model,
        typeof params.options.reasoningLevel === "string"
          ? params.options.reasoningLevel
          : undefined,
      );
      if (nextModel && nextModel !== params.options.model) {
        resolvedModel = nextModel;
        changed = true;
      }
    }

    let strippedCompactInput: PromptInputItem[] | undefined;
    if (request.method === "turn/start") {
      const stripped = stripAgentOnlyForStandaloneCompact(params["input"]);
      if (stripped) {
        strippedCompactInput = stripped;
        changed = true;
      }
    }

    if (!changed) return { request, line };

    const next: JsonRpcRequestMessage = {
      ...request,
      params: {
        ...params,
        ...(strippedCompactInput ? { input: strippedCompactInput } : {}),
        ...(params.providerOptions ? { providerOptions } : {}),
        ...(params.options
          ? {
              options: {
                ...params.options,
                ...(resolvedModel ? { model: resolvedModel } : {}),
                ...(params.options.providerOptions
                  ? { providerOptions: optionsProviderOptions }
                  : {}),
              },
            }
          : {}),
      },
    };
    return { request: next, line: JSON.stringify(next) };
  }

  return experimental_defineProviderBridge({
    handleLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: JsonRpcRequestMessage;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequestMessage;
      } catch {
        inner.handleLine(line);
        return;
      }
      if (parsed.method === "model/list" && parsed.id !== undefined) {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: parsed.id,
            result: {
              models: AGY_POOL_MODELS,
              selectedOnlyModels: [],
            },
          })}\n`,
        );
        return;
      }
      const { request, line: localLine } = localizeRequest(parsed, trimmed);
      if (request.method === "initialize" && request.id !== undefined) {
        forwardInitialize(request, localLine);
        return;
      }
      if (request.method === "skills/configure") {
        const roots = request.params?.["roots"];
        skillRoots = Array.isArray(roots) ? (roots as SkillRootWire[]) : null;
      }
      if (request.method !== undefined && SESSION_METHODS.has(request.method)) {
        const sessionOpts =
          request.params?.options?.providerOptions ?? request.params?.providerOptions;
        forwardSession(localLine, sessionOpts);
        return;
      }
      inner.handleLine(localLine === trimmed ? line : localLine);
    },
    ...(inner.start ? { start: (ctx) => inner.start?.(ctx) } : {}),
    ...(inner.onClose ? { onClose: () => inner.onClose?.() } : {}),
    ...(inner.onSigterm ? { onSigterm: () => inner.onSigterm?.() } : {}),
    ...(inner.onSigint ? { onSigint: () => inner.onSigint?.() } : {}),
  });
}

const defaultAccountPool = createAgyAccountPool();

export const experimental_providerBridge = createAgyPoolProviderBridge({
  inner: experimental_acpProviderBridge,
  localizeLaunchSpec: (spec) => localizeAgyLaunchSpec(spec),
  pool: defaultAccountPool,
});

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    status: () => defaultAccountPool.getStatus(),
    checkAccounts: ({ id }) => defaultAccountPool.checkAccounts(id),
    importCliAccount: ({ label }) => defaultAccountPool.importCliAccount({ label }),
    startCodeLogin: ({ id, label }, context) =>
      defaultAccountPool.startCodeLogin({
        id,
        label,
        retainWorker: () => {
          const lease = context.experimental_retainWorker?.();
          return () => lease?.dispose();
        },
      }),
    completeCodeLogin: ({ sessionId, code }) =>
      defaultAccountPool.completeCodeLogin({ sessionId, code }),
    cancelCodeLogin: ({ sessionId }) => defaultAccountPool.cancelCodeLogin({ sessionId }),
    updateAccount: ({ id, enabled, label, makeNext, clearQuota }) =>
      defaultAccountPool.updateAccount({ id, enabled, label, makeNext, clearQuota }),
    removeAccount: ({ id }) => defaultAccountPool.removeAccount(id),
  },
  dispose: async () => {
    defaultAccountPool.dispose();
  },
});
