export interface AgyPermissionCli {
  full?: string[];
  workspaceWrite?: string[];
  insertAfterArgs?: number;
}

export const ANTIGRAVITY_ACP_DIALECT = "antigravity" as const;

export const ANTIGRAVITY_PERMISSION_CLI = {
  full: ["--dangerously-skip-permissions"],
  insertAfterArgs: 1,
} satisfies AgyPermissionCli;

export const ANTIGRAVITY_NATIVE_SKILL_ROOTS = {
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

/**
 * Re-anchors `permissionCli.insertAfterArgs` to the end of `args` once the
 * host wraps the server launch spec behind the Node failover shim, so flags
 * like `--dangerously-skip-permissions` are appended to the wrapped agent CLI
 * instead of injected before the shim or binary path.
 */
export function withShimmedPermissionCli(
  permissionCli: AgyPermissionCli | undefined,
  argsLength: number,
): AgyPermissionCli | undefined {
  if (!permissionCli) return undefined;
  return {
    ...permissionCli,
    insertAfterArgs: argsLength,
  };
}
