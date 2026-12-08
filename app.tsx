import { useCallback, useEffect, useState } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { AgyAccountView, HostEntry } from "./contract";
import type { rpcContract } from "./server";

function formatTimestamp(iso: string | null): string {
  if (!iso) return "ещё не использовался";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "ещё не использовался";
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
  const isSignedIn = account.status === "signed_in";
  const hasQuotaCooldown = Boolean(
    account.quotaExhaustedUntil && Date.parse(account.quotaExhaustedUntil) > Date.now(),
  );

  return (
    <div className="rounded-md border p-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-sm">{account.label}</span>
          <span className="text-xs text-muted-foreground">({account.id})</span>
          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              isSignedIn
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
            }`}
          >
            {isSignedIn ? "Авторизован" : "Не авторизован"}
          </span>
          {account.useSystemHome ? (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              Системный CLI
            </span>
          ) : (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              Изолированный слот
            </span>
          )}
          {!account.enabled ? (
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              На паузе
            </span>
          ) : null}
          {hasQuotaCooldown ? (
            <span className="rounded bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive">
              Лимит до {formatTimestamp(account.quotaExhaustedUntil)}
            </span>
          ) : null}
          {account.isNextInRotation ? (
            <span className="rounded bg-blue-500/15 px-2 py-0.5 text-xs font-medium text-blue-600 dark:text-blue-400">
              Следующий чат
            </span>
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground">
          Чатов: <span className="font-medium text-foreground">{account.assignedThreads}</span> ·{" "}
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
          Временно исключён из очереди: {account.quotaError}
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
            Сбросить лимит
          </button>
        ) : null}
        {!account.isNextInRotation && account.enabled && isSignedIn ? (
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs hover:bg-muted"
            disabled={busy}
            onClick={() => onMakeNext(account.id)}
          >
            Сделать следующим
          </button>
        ) : null}
        <button
          type="button"
          className="rounded border px-2 py-1 text-xs hover:bg-muted"
          disabled={busy}
          onClick={() => onToggleEnabled(account.id, !account.enabled)}
        >
          {account.enabled ? "Поставить на паузу" : "Включить в ротацию"}
        </button>
        <button
          type="button"
          className="rounded border px-2 py-1 text-xs hover:bg-muted"
          disabled={busy}
          onClick={() => onCheck(account.id)}
        >
          Проверить квоты
        </button>
        {!account.useSystemHome ? (
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs hover:bg-muted"
            disabled={busy}
            onClick={() => onReloginLink(account.id)}
          >
            Перевойти по ссылке
          </button>
        ) : null}
        <button
          type="button"
          className="rounded border border-destructive/40 px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
          disabled={busy}
          onClick={() => onRemove(account.id)}
        >
          Удалить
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
            ? `Ошибка связи с хостом: ${host.error}`
            : host.connected
              ? "Нет ответа от хоста"
              : "Машина не в сети"}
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
              ({st.agyFound ? "agy установлен" : "agy не найден"})
            </span>
          </div>
          <div className="text-xs text-muted-foreground">
            Активных аккаунтов в ротации: <span className="font-medium text-foreground">{activeCount}</span> из{" "}
            {st.accounts.length} · Привязано чатов: {st.totalAssignedThreads}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
            disabled={busy || !st.agyFound}
            onClick={() => onCheckAll(host.hostId)}
          >
            Обновить квоты
          </button>
          <button
            type="button"
            className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
            disabled={busy || !st.agyFound}
            onClick={() => onImportCli(host.hostId, newLabel.trim() || undefined)}
          >
            Импортировать системный agy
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
            В пуле пока нет аккаунтов. Нажмите «Импортировать системный agy» для первого аккаунта или «Добавить аккаунт по ссылке» для второго.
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
            Вход в Google для «{pending.label}» ({pending.accountId})
          </div>
          <div className="text-xs text-muted-foreground">
            1. Откройте ссылку ниже и войдите во второй аккаунт Google (Antigravity Ultra). 2. Скопируйте код авторизации (или полный URL страницы после редиректа) и вставьте сюда:
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={pending.authUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded border px-2.5 py-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-muted"
            >
              Открыть страницу входа Google
            </a>
            <button
              type="button"
              className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
              onClick={copyAuthUrl}
            >
              {copiedUrl ? "Ссылка скопирована" : "Скопировать ссылку"}
            </button>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <input
              type="text"
              value={authCode}
              onChange={(e) => setAuthCode(e.target.value)}
              placeholder="Вставьте код или полный URL callback..."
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
              Подтвердить код
            </button>
            <button
              type="button"
              className="rounded border px-2.5 py-1 text-xs hover:bg-muted"
              disabled={busy}
              onClick={() => onCancelCodeLogin(host.hostId, pending.sessionId)}
            >
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="Название нового аккаунта (напр. Ultra 2 — kirill.vech1)"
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
            + Добавить аккаунт по ссылке
          </button>
        </div>
      )}
    </div>
  );
}

function AntigravityPoolSettings() {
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
        <strong>Antigravity Pool:</strong> распределяет новые чаты BB по кругу (round-robin) между несколькими аккаунтами Google Antigravity Ultra. Каждый аккаунт хранит авторизацию в изолированном слоте, при этом общие скиллы, плагины, MCP, <code>AGENTS.md</code> и история сессий (<code>~/.gemini</code>) доступны всем аккаунтам, а при лимите квоты срабатывает автоматический failover на здоровый аккаунт.
      </div>
      {error ? <div className="rounded bg-destructive/10 p-2 text-xs text-destructive">{error}</div> : null}
      {hosts === null ? (
        <div className="text-sm text-muted-foreground">Проверяю аккаунты Antigravity на подключённых машинах...</div>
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
          Обновить статус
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
    title: "Antigravity Pool — аккаунты Ultra",
    description:
      "Пул аккаунтов Google Antigravity (agy) с round-robin ротацией, живыми квотами и автопереключением при лимите.",
    component: AntigravityPoolSettings,
  });
});
