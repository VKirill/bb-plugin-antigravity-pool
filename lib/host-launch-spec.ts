import os from "node:os";
import {
  defaultPoolDir,
  findAgyCommand,
  findAgyWrapperCommand,
  type AgyAcpLaunchSpec,
} from "./account-pool.js";
import { ensureMaterializedShim } from "./shim-source.js";

/**
 * Rewrites server-built launch specs to this host's Node binary, materialized
 * self-contained stdio failover shim, and local `agy_acp_server.par` (preferred,
 * for context usage + effort-variant catalog) or fallback `agy acp`.
 */
export function localizeAgyLaunchSpec(
  spec: AgyAcpLaunchSpec,
  homeDir: string = os.homedir(),
  poolDir: string = defaultPoolDir(homeDir),
): AgyAcpLaunchSpec {
  const shimPath = ensureMaterializedShim(poolDir);
  const wrapper = findAgyWrapperCommand(homeDir);
  const agy = findAgyCommand(homeDir);

  if (wrapper) {
    return {
      ...spec,
      command: process.execPath,
      args: [shimPath, wrapper, "--stdio"],
    };
  }
  if (agy) {
    return {
      ...spec,
      command: process.execPath,
      args: [shimPath, agy, "acp", "--stdio"],
    };
  }
  return {
    ...spec,
    command: process.execPath,
    args: [shimPath, "agy", "acp", "--stdio"],
  };
}
