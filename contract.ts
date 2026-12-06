import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const agyQuotaBucketSchema = z.object({
  group: z.string(),
  window: z.string(),
  remainingPct: z.number().int().min(0).max(100),
  resetsAt: z.string().nullable(),
});
export type AgyQuotaBucket = z.infer<typeof agyQuotaBucketSchema>;

export const agyAccountSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  useSystemHome: z.boolean(),
  status: z.enum(["signed_in", "signed_out", "unknown"]),
  email: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  quotaExhaustedUntil: z.string().nullable(),
  quotaError: z.string().nullable(),
  quotas: z.array(agyQuotaBucketSchema),
  assignedThreads: z.number().int().nonnegative(),
  isNextInRotation: z.boolean(),
});
export type AgyAccountView = z.infer<typeof agyAccountSchema>;

export const pendingAuthSchema = z.object({
  sessionId: z.string(),
  accountId: z.string(),
  label: z.string(),
  authUrl: z.string(),
  startedAt: z.string(),
});
export type PendingAuthView = z.infer<typeof pendingAuthSchema>;

export const hostStatusSchema = z.object({
  platform: z.string(),
  agyFound: z.boolean(),
  agyPath: z.string().nullable(),
  wrapperPath: z.string().nullable(),
  poolDir: z.string(),
  cursor: z.number().int().nonnegative(),
  totalAssignedThreads: z.number().int().nonnegative(),
  accounts: z.array(agyAccountSchema),
  pendingAuth: pendingAuthSchema.nullable(),
  problems: z.array(z.string()),
});
export type HostStatus = z.infer<typeof hostStatusSchema>;

export const hostContract = defineRpcContract({
  status: {
    input: z.object({}).strict(),
    output: hostStatusSchema,
    experimental_retryable: true,
  },
  checkAccounts: {
    input: z.object({ id: z.string().optional() }).strict(),
    output: hostStatusSchema,
  },
  startCodeLogin: {
    input: z
      .object({
        id: z.string().optional(),
        label: z.string().optional(),
      })
      .strict(),
    output: hostStatusSchema,
  },
  completeCodeLogin: {
    input: z
      .object({
        sessionId: z.string().optional(),
        code: z.string().min(1),
      })
      .strict(),
    output: hostStatusSchema,
  },
  cancelCodeLogin: {
    input: z
      .object({
        sessionId: z.string().optional(),
      })
      .strict(),
    output: hostStatusSchema,
  },
  importCliAccount: {
    input: z
      .object({
        label: z.string().optional(),
      })
      .strict(),
    output: hostStatusSchema,
  },
  updateAccount: {
    input: z
      .object({
        id: z.string(),
        enabled: z.boolean().optional(),
        label: z.string().optional(),
        makeNext: z.boolean().optional(),
        clearQuota: z.boolean().optional(),
      })
      .strict(),
    output: hostStatusSchema,
  },
  removeAccount: {
    input: z.object({ id: z.string() }).strict(),
    output: hostStatusSchema,
  },
});

export const hostEntrySchema = z.object({
  hostId: z.string(),
  name: z.string(),
  connected: z.boolean(),
  status: hostStatusSchema.nullable(),
  error: z.string().nullable(),
});
export type HostEntry = z.infer<typeof hostEntrySchema>;

export const rpcContract = defineRpcContract({
  hosts: {
    input: z.object({ hostId: z.string().optional() }).strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  checkAccounts: {
    input: z
      .object({
        hostId: z.string(),
        id: z.string().optional(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  startCodeLogin: {
    input: z
      .object({
        hostId: z.string(),
        id: z.string().optional(),
        label: z.string().optional(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  completeCodeLogin: {
    input: z
      .object({
        hostId: z.string(),
        sessionId: z.string().optional(),
        code: z.string().min(1),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  cancelCodeLogin: {
    input: z
      .object({
        hostId: z.string(),
        sessionId: z.string().optional(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  importCliAccount: {
    input: z
      .object({
        hostId: z.string(),
        label: z.string().optional(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  updateAccount: {
    input: z
      .object({
        hostId: z.string(),
        id: z.string(),
        enabled: z.boolean().optional(),
        label: z.string().optional(),
        makeNext: z.boolean().optional(),
        clearQuota: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
  removeAccount: {
    input: z
      .object({
        hostId: z.string(),
        id: z.string(),
      })
      .strict(),
    output: z.object({ hosts: z.array(hostEntrySchema) }),
  },
});
