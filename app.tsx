import { useCallback, useEffect, useState } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { AgyAccountView, HostEntry } from "./contract";
import { detectLocale, t, useLocale } from "./i18n";
import type { rpcContract } from "./server";

/** Default labels the pool gave the System CLI account (older versions stored the Russian one). */
const DEFAULT_SYSTEM_LABELS = new Set(["Main account (CLI)", "Основной аккаунт (CLI)"]);

function displayLabel(label: string): string {
  return DEFAULT_SYSTEM_LABELS.has(label) ? t("mainAccountCli") : label;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return t("neverUsed");
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return t("neverUsed");
  return new Date(ms).toLocaleString();
}

function AccountRowCard({
  account,
  busy,
  onMakeNext,
  onToggleEnabled,
  onClearQuota,
  onCheck,
  onReloginLink,
  onRemove,
}: {
  account: AgyAccountView;
  busy: boolean;
  onMakeNext: (id: string) => void;
  onToggleEnabled: (id: string, enabled: boolean) => void;
  onClearQuota: (id: string) => void;
  onCheck: (id: string) => void;
  onReloginLink: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  useLocale();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  useEffect(() => {
    if (!confirmingRemove) return;
    const timer = setTimeout(() => setConfirmingRemove(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmingRemove]);
  const isSignedIn = account.status === "signed_in";
  const hasQuotaCooldown = Boolean(
    account.quotaExhaustedUntil && Date.parse(account.quotaExhaustedUntil) > Date.now(),
  );

  return (
    <div className="rounded-md border p-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-sm">{displayLabel(account.label)}</span>
          <span className="text-xs text-muted-foreground">({account.id})</span>
          {account.email ? (
            <span className="text-xs text-muted-foreground" data-agy-email="">
              {account.email}
            </span>
          ) : null}
          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              isSignedIn
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
            }`}
          >
            {isSignedIn ? t("signedIn") : t("signedOut")}
          </span>
          {account.useSystemHome ? (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t("systemCli")}
            </span>
          ) : (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t("isolatedSlot")}
            </span>
          )}
          {!account.enabled ? (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t("paused")}
            </span>
          ) : null}
          {hasQuotaCooldown ? (
            <span className="rounded bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive">
              {t("limitUntil", { time: formatTimestamp(account.quotaExhaustedUntil) })}
            </span>
          ) : null}
          {account.isNextInRotation ? (
            <span className="rounded bg-blue-500/15 px-2 py-0.5 text-xs font-medium text-blue-600 dark:text-blue-400">
              {t("nextChat")}
            </span>
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground">
          {t("chats")}: <span className="font-medium text-foreground">{account.assignedThreads}</span> ·{" "}
          {formatTimestamp(account.lastUsedAt)}
        </div>
      </div>

      {account.quotas.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-0.5">
          {account.quotas.map((q) => (
            <div
              key={`${q.group}-${q.window}`}
              className="rounded border bg-muted/30 px-2 py-1 text-xs flex items-center justify-between gap-2"
            >
              <span className="text-muted-foreground truncate">
                {q.group} · {q.window.replace(/ Limit Remaining/i, "")}
              </span>
              <span
                className={`font-medium ${
                  q.remainingPct <= 10
                    ? "text-destructive"
                    : q.remainingPct <= 35
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400"
                }`}
              >
                {q.remainingPct}%
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {hasQuotaCooldown && account.quotaError ? (
        <div className="text-xs text-destructive">
          {t("excludedTemporarily", { reason: account.quotaError })}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5 pt-1">
        {hasQuotaCooldown ? (
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs hover:bg-muted"
            disabled={busy}
            onClick={() => onClearQuota(account.id)}
          >
            {t("clearLimit")}
          </button>
        ) : null}
        {!account.isNextInRotation && account.enabled && isSignedIn ? (
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs hover:bg-muted"
            disabled={busy}
            onClick={() => onMakeNext(account.id)}
          >
            {t("makeNext")}
          </button>
        ) : null}
        <button
          type="button"
          className="rounded border px-2 py-1 text-xs hover:bg-muted"
          disabled={busy}
          onClick={() => onToggleEnabled(account.id, !account.enabled)}
        >
          {account.enabled ? t("pause") : t("enable")}
        </button>
        <button
          type="button"
          className="rounded border px-2 py-1 text-xs hover:bg-muted"
          disabled={busy}
          onClick={() => onCheck(account.id)}
        >
          {t("checkQuotas")}
        </button>
        {!account.useSystemHome ? (
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs hover:bg-muted"
            disabled={busy}
            onClick={() => onReloginLink(account.id)}
          >
            {t("relogin")}
          </button>
        ) : null}
        <button
          type="button"
          className="rounded border border-destructive/40 px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
          disabled={busy}
          onClick={() => {
            if (!confirmingRemove) {
              setConfirmingRemove(true);
              return;
            }
            setConfirmingRemove(false);
            onRemove(account.id);
          }}
        >
          {confirmingRemove ? t("confirmRemove") : t("remove")}
        </button>
      </div>
    </div>
  );
}

function HostPoolCard({
  host,
  busy,
  onCheckAll,
  onCheckOne,
  onStartCodeLogin,
  onCompleteCodeLogin,
  onCancelCodeLogin,
  onImportCli,
  onUpdateAccount,
  onRemoveAccount,
}: {
  host: HostEntry;
  busy: boolean;
  onCheckAll: (hostId: string) => void;
  onCheckOne: (hostId: string, id: string) => void;
  onStartCodeLogin: (hostId: string, opts: { id?: string; label?: string }) => void;
  onCompleteCodeLogin: (hostId: string, sessionId: string, code: string) => void;
  onCancelCodeLogin: (hostId: string, sessionId: string) => void;
  onImportCli: (hostId: string, label?: string) => void;
  onUpdateAccount: (
    hostId: string,
    opts: { id: string; enabled?: boolean; makeNext?: boolean; clearQuota?: boolean },
  ) => void;
  onRemoveAccount: (hostId: string, id: string) => void;
}) {
  useLocale();
  const [newLabel, setNewLabel] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  const st = host.status;
  if (!st) {
    return (
      <div className="rounded-md border p-3 text-sm">
        <div className="font-medium">{host.name}</div>
        <div className="text-muted-foreground">
          {host.error
            ? t("hostError", { error: host.error })
            : host.connected
              ? t("hostNoResponse")
              : t("hostOffline")}
        </div>
      </div>
    );
  }

  const pending = st.pendingAuth;
  const activeCount = st.accounts.filter((a) => a.enabled && a.status === "signed_in").length;

  const copyAuthUrl = () => {
    if (!pending?.authUrl) return;
    void globalThis.navigator?.clipboard?.writeText(pending.authUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <div className="rounded-md border p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">
            {host.name}{" "}
            <span className="text-xs font-normal text-muted-foreground">
              ({st.agyFound ? t("agyInstalled") : t("agyMissing")})
            </span>
          </div>
          <div className="text-xs text-muted-foreground">
            {t("activeInRotation")}: <span className="font-medium text-foreground">{activeCount}</span> {t("of")}{" "}
            {st.accounts.length} · {t("assignedChats")}: {st.totalAssignedThreads}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
            disabled={busy || !st.agyFound}
            onClick={() => onCheckAll(host.hostId)}
          >
            {t("refreshQuotas")}
          </button>
          <button
            type="button"
            className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
            disabled={busy || !st.agyFound}
            onClick={() => onImportCli(host.hostId, newLabel.trim() || undefined)}
          >
            {t("importSystem")}
          </button>
        </div>
      </div>

      {st.problems.map((p) => (
        <div key={p} className="rounded bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {p}
        </div>
      ))}

      <div className="flex flex-col gap-2">
        {st.accounts.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            {t("emptyPool")}
          </div>
        ) : (
          st.accounts.map((acc) => (
            <AccountRowCard
              key={acc.id}
              account={acc}
              busy={busy}
              onMakeNext={(id) => onUpdateAccount(host.hostId, { id, makeNext: true })}
              onToggleEnabled={(id, enabled) => onUpdateAccount(host.hostId, { id, enabled })}
              onClearQuota={(id) => onUpdateAccount(host.hostId, { id, clearQuota: true })}
              onCheck={(id) => onCheckOne(host.hostId, id)}
              onReloginLink={(id) => onStartCodeLogin(host.hostId, { id })}
              onRemove={(id) => onRemoveAccount(host.hostId, id)}
            />
          ))
        )}
      </div>

      {pending ? (
        <div className="rounded-md border border-blue-500/40 bg-blue-500/5 p-3 flex flex-col gap-2">
          <div className="text-xs font-medium">
            {t("googleSignInFor", { label: pending.label, id: pending.accountId })}
          </div>
          <div className="text-xs text-muted-foreground">
            {t("signInSteps")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={pending.authUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded border px-2.5 py-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-muted"
            >
              {t("openGoogleSignIn")}
            </a>
            <button
              type="button"
              className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
              onClick={copyAuthUrl}
            >
              {copiedUrl ? t("linkCopied") : t("copyLink")}
            </button>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <input
              type="text"
              value={authCode}
              onChange={(e) => setAuthCode(e.target.value)}
              placeholder={t("codePlaceholder")}
              className="flex-1 min-w-[220px] rounded border bg-background px-2.5 py-1 text-xs"
            />
            <button
              type="button"
              className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
              disabled={busy || !authCode.trim()}
              onClick={() => {
                onCompleteCodeLogin(host.hostId, pending.sessionId, authCode.trim());
                setAuthCode("");
              }}
            >
              {t("confirmCode")}
            </button>
            <button
              type="button"
              className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
              disabled={busy}
              onClick={() => onCancelCodeLogin(host.hostId, pending.sessionId)}
            >
              {t("cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder={t("newAccountPlaceholder")}
            className="flex-1 min-w-[220px] rounded border bg-background px-2.5 py-1 text-xs"
          />
          <button
            type="button"
            className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted"
            disabled={busy || !st.agyFound}
            onClick={() => {
              onStartCodeLogin(host.hostId, { label: newLabel.trim() || undefined });
              setNewLabel("");
            }}
          >
            {t("addViaLink")}
          </button>
        </div>
      )}
    </div>
  );
}

function AntigravityPoolSettings() {
  useLocale();
  const rpc = useRpc<typeof rpcContract>();
  const [hosts, setHosts] = useState<HostEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runRpc = useCallback(
    async <T extends { hosts: HostEntry[] }>(fn: () => Promise<T>) => {
      setBusy(true);
      setError(null);
      try {
        const res = await fn();
        setHosts(res.hosts);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const load = useCallback(() => {
    void runRpc(() => rpc.call("hosts", {}));
  }, [rpc, runRpc]);

  useEffect(() => load(), [load]);

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-md border p-3 text-xs text-muted-foreground">
        <strong>Antigravity Pool</strong> {t("intro")}
      </div>
      {error ? <div className="rounded bg-destructive/10 p-2 text-xs text-destructive">{error}</div> : null}
      {hosts === null ? (
        <div className="text-sm text-muted-foreground">{t("loading")}</div>
      ) : null}
      {hosts !== null && !hosts.some((h) => h.connected && (h.status?.agyFound || h.error)) ? (
        <div className="rounded-md border p-3 text-xs text-muted-foreground">{t("noHostsWithAgy")}</div>
      ) : null}
      {hosts
        ?.filter((h) => h.connected && (h.status?.agyFound || h.error))
        .map((h) => (
          <HostPoolCard
            key={h.hostId}
            host={h}
            busy={busy}
            onCheckAll={(hostId) => void runRpc(() => rpc.call("checkAccounts", { hostId }))}
            onCheckOne={(hostId, id) => void runRpc(() => rpc.call("checkAccounts", { hostId, id }))}
            onImportCli={(hostId, label) =>
              void runRpc(() => rpc.call("importCliAccount", { hostId, ...(label ? { label } : {}) }))
            }
            onStartCodeLogin={(hostId, opts) =>
              void runRpc(() => rpc.call("startCodeLogin", { hostId, ...opts }))
            }
            onCompleteCodeLogin={(hostId, sessionId, code) =>
              void runRpc(() => rpc.call("completeCodeLogin", { hostId, sessionId, code }))
            }
            onCancelCodeLogin={(hostId, sessionId) =>
              void runRpc(() => rpc.call("cancelCodeLogin", { hostId, sessionId }))
            }
            onUpdateAccount={(hostId, opts) =>
              void runRpc(() => rpc.call("updateAccount", { hostId, ...opts }))
            }
            onRemoveAccount={(hostId, id) =>
              void runRpc(() => rpc.call("removeAccount", { hostId, id }))
            }
          />
        ))}
      <div>
        <button
          type="button"
          className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
          disabled={busy}
          onClick={load}
        >
          {t("refreshStatus")}
        </button>
      </div>
    </div>
  );
}

function AntigravityPoolIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width="1em" height="1em" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="agy-pool-inline" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="50%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#06B6D4" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.2L4.2 19.6C3.9 20.3 4.5 21 5.2 20.8L12 18.2L18.8 20.8C19.5 21 20.1 20.3 19.8 19.6L12 2.2Z"
        fill="url(#agy-pool-inline)"
      />
      <circle cx="18.5" cy="6" r="2.8" fill="#10B981" stroke="#ffffff" strokeWidth="1.2" />
    </svg>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_providerIcon({
    providerKind: "agent",
    providerId: "antigravity-pool",
    icon: AntigravityPoolIcon,
  });
  app.slots.settingsSection({
    id: "antigravity-pool-accounts",
    title: t("sectionTitle", undefined, detectLocale()),
    description: t("sectionDescription", undefined, detectLocale()),
    component: AntigravityPoolSettings,
  });
});
