export interface AgyReasoningOption {
  reasoningEffort: "low" | "medium" | "high" | "xhigh";
  label?: string;
  description: string;
}

export interface AgyCatalogModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  reasoningDiscovery: "known";
  supportedReasoningEfforts: readonly AgyReasoningOption[];
  defaultReasoningEffort: "low" | "medium" | "high" | "xhigh";
  isDefault: boolean;
}

const EFFORT_LOW: AgyReasoningOption = {
  reasoningEffort: "low",
  label: "Low",
  description: "Low reasoning effort",
};
const EFFORT_MEDIUM: AgyReasoningOption = {
  reasoningEffort: "medium",
  label: "Medium",
  description: "Medium reasoning effort",
};
const EFFORT_HIGH: AgyReasoningOption = {
  reasoningEffort: "high",
  label: "High",
  description: "High reasoning effort",
};
const EFFORT_XHIGH: AgyReasoningOption = {
  reasoningEffort: "xhigh",
  label: "XHigh",
  description: "Extra high reasoning effort",
};

/**
 * Curated Gemini-only Antigravity catalog with native BB reasoning levels.
 * Claude models and flat per-effort duplicate entries are intentionally excluded.
 */
export const AGY_POOL_MODELS: readonly AgyCatalogModel[] = [
  {
    id: "gemini-4-neon",
    model: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    description: "Google Antigravity — flagship Gemini 4 Neon model.",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [EFFORT_LOW, EFFORT_MEDIUM, EFFORT_HIGH, EFFORT_XHIGH],
    defaultReasoningEffort: "high",
    isDefault: true,
  },
  {
    id: "gemini-4-carbon",
    model: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    description: "Google Antigravity — balanced Gemini 4 Carbon model.",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [EFFORT_LOW, EFFORT_MEDIUM, EFFORT_HIGH],
    defaultReasoningEffort: "medium",
    isDefault: false,
  },
  {
    id: "gemini-helium",
    model: "gemini-helium",
    displayName: "Gemini Helium",
    description: "Google Antigravity — fast, high-efficiency Gemini Helium model.",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [EFFORT_LOW, EFFORT_MEDIUM, EFFORT_HIGH, EFFORT_XHIGH],
    defaultReasoningEffort: "high",
    isDefault: false,
  },
  {
    id: "gemini-4-hydrogen",
    model: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen",
    description: "Google Antigravity — fast Gemini 4 Hydrogen model.",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [EFFORT_LOW, EFFORT_MEDIUM, EFFORT_HIGH, EFFORT_XHIGH],
    defaultReasoningEffort: "medium",
    isDefault: false,
  },
];

const MODEL_BY_ID = new Map(AGY_POOL_MODELS.map((m) => [m.id, m]));
const MODEL_ALIASES: Readonly<Record<string, string>> = {
  "gemini-4-helium": "gemini-helium",
};
const EFFORT_SUFFIX_RE =
  /^(gemini-(?:4-(?:neon|carbon|helium|hydrogen)|helium))-(low|medium|high|xhigh)$/;

/**
 * Resolves a base model id (`gemini-4-neon`, `gemini-helium`) + BB native `reasoningLevel` (`low`/`medium`/`high`/`xhigh`)
 * into the concrete per-effort ACP variant id expected by `agy_acp_server.par` / `agy acp`
 * (e.g. `gemini-4-neon-high`, `gemini-helium-high`).
 */
export function resolveAgyVariantModelId(
  model: string | undefined,
  reasoningLevel?: string,
): string | undefined {
  if (!model || model === "acp-default") return model;

  const trimmed = model.trim();
  const suffixMatch = trimmed.match(EFFORT_SUFFIX_RE);
  const rawBaseId = suffixMatch ? suffixMatch[1]! : trimmed;
  const baseId = MODEL_ALIASES[rawBaseId] ?? rawBaseId;
  const embeddedEffort = suffixMatch ? suffixMatch[2]! : undefined;

  const entry = MODEL_BY_ID.get(baseId);
  if (!entry) return trimmed;

  const supported = new Set<string>(
    entry.supportedReasoningEfforts.map((e) => e.reasoningEffort),
  );
  let desired = (reasoningLevel || embeddedEffort || entry.defaultReasoningEffort).toLowerCase();
  if (desired === "max") desired = supported.has("xhigh") ? "xhigh" : "high";
  if (desired === "none" || desired === "minimal") desired = "low";
  if (!supported.has(desired)) {
    desired = desired === "xhigh" && supported.has("high") ? "high" : entry.defaultReasoningEffort;
  }

  return `${entry.id}-${desired}`;
}
