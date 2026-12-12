export interface PromptMentionResource {
  kind?: unknown;
  trigger?: unknown;
  name?: unknown;
  source?: unknown;
  origin?: unknown;
}

export interface PromptMention {
  start?: unknown;
  end?: unknown;
  resource?: PromptMentionResource;
}

export interface PromptInputItem {
  type?: unknown;
  text?: unknown;
  mentions?: unknown;
  visibility?: unknown;
  [key: string]: unknown;
}

function isStandaloneBuiltinCompactMention(mention: unknown): mention is {
  start: number;
  end: number;
  resource: {
    kind: "command";
    trigger: "/";
    name: "compact";
    source: "command";
    origin: "builtin";
  };
} {
  if (!mention || typeof mention !== "object") return false;
  const candidate = mention as PromptMention;
  if (typeof candidate.start !== "number" || typeof candidate.end !== "number") {
    return false;
  }
  const res = candidate.resource;
  if (!res || typeof res !== "object") return false;
  return (
    res.kind === "command" &&
    res.trigger === "/" &&
    res.name === "compact" &&
    res.source === "command" &&
    res.origin === "builtin"
  );
}

/**
 * BB plugins (such as `hindsight-memory` auto-recall) can append hidden
 * `visibility: "agent-only"` text items to `turn/start` `params.input`.
 * `@get-bb/plugin-sdk`'s ACP bridge checks `isStandaloneBuiltinCompactCommand`
 * across every item without ignoring `agent-only` items, so `/compact` falls
 * back to a regular turn instead of native `startCompaction`.
 *
 * When the visible (non-`agent-only`) items represent a standalone builtin
 * `/compact` command, strip the `agent-only` items so the ACP bridge routes
 * the turn through native compaction.
 */
export function stripAgentOnlyForStandaloneCompact(
  input: unknown,
): PromptInputItem[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;

  const visible: PromptInputItem[] = [];
  let strippedCount = 0;

  for (const raw of input) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as PromptInputItem;
    if (item.visibility === "agent-only") {
      strippedCount += 1;
      continue;
    }
    visible.push(item);
  }

  if (strippedCount === 0 || visible.length === 0) return null;

  let compactHit: { itemIndex: number; start: number; end: number } | null = null;

  for (let i = 0; i < visible.length; i += 1) {
    const item = visible[i]!;
    if (item.type !== "text" || typeof item.text !== "string") {
      return null;
    }
    const mentions = Array.isArray(item.mentions) ? item.mentions : [];
    for (const mention of mentions) {
      if (!mention || typeof mention !== "object") continue;
      const res = (mention as PromptMention).resource;
      if (
        res &&
        typeof res === "object" &&
        res.kind === "command" &&
        res.trigger === "/" &&
        res.name === "compact"
      ) {
        if (compactHit !== null || !isStandaloneBuiltinCompactMention(mention)) {
          return null;
        }
        if (
          mention.start < 0 ||
          mention.end > item.text.length ||
          mention.start >= mention.end ||
          item.text.slice(mention.start, mention.end) !== "/compact"
        ) {
          return null;
        }
        compactHit = { itemIndex: i, start: mention.start, end: mention.end };
      }
    }
  }

  if (!compactHit) return null;

  for (let i = 0; i < visible.length; i += 1) {
    const text = visible[i]!.text as string;
    const remaining =
      i === compactHit.itemIndex
        ? text.slice(0, compactHit.start) + text.slice(compactHit.end)
        : text;
    if (remaining.trim() !== "") {
      return null;
    }
  }

  return visible;
}
