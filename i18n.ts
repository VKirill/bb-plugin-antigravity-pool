// UI strings follow BB's interface language (<html lang>) or the Russifier
// plugin, which translates BB in place; English by default. The Russian
// dictionary must carry every English key (enforced by its type).
import { useSyncExternalStore } from "react";

const en = {
  sectionTitle: "Antigravity Pool — accounts",
  sectionDescription:
    "Pool of Google Antigravity (agy) accounts: round-robin chat rotation, live quotas and automatic failover when a quota runs out.",
  intro:
    "spreads new BB chats across several Google Antigravity accounts in turn (round-robin). Each account keeps its sign-in in an isolated slot, while skills, plugins, MCP servers, AGENTS.md and chat history (~/.gemini) stay shared. When an account hits its quota, the turn moves to a healthy account automatically.",
  loading: "Checking Antigravity accounts on connected machines…",
  refreshStatus: "Refresh status",
  noHostsWithAgy:
    "No connected machine has the Antigravity CLI (agy). Install agy on a machine connected to BB, sign in with `agy`, then press “Refresh status”.",
  mainAccountCli: "Main account (CLI)",
  neverUsed: "not used yet",
  signedIn: "Signed in",
  signedOut: "Signed out",
  systemCli: "System CLI",
  isolatedSlot: "Isolated slot",
  paused: "Paused",
  limitUntil: "Limited until {time}",
  nextChat: "Next chat",
  chats: "Chats",
  excludedTemporarily: "Temporarily out of rotation: {reason}",
  clearLimit: "Clear limit",
  makeNext: "Make next",
  pause: "Pause",
  enable: "Add to rotation",
  checkQuotas: "Check quotas",
  relogin: "Sign in again",
  remove: "Remove",
  confirmRemove: "Click again to remove",
  hostError: "Host connection error: {error}",
  hostNoResponse: "No response from the host",
  hostOffline: "Machine is offline",
  agyInstalled: "agy installed",
  agyMissing: "agy not found",
  activeInRotation: "Active accounts in rotation",
  of: "of",
  assignedChats: "Chats assigned",
  refreshQuotas: "Refresh quotas",
  importSystem: "Import system agy",
  emptyPool:
    "The pool has no accounts yet. Press “Import system agy” to add the account already signed in to agy, or “Add account via link” to sign in to another Google account.",
  googleSignInFor: "Google sign-in for “{label}” ({id})",
  signInSteps:
    "1. Open the link below and sign in to the Google account you want to add. 2. Copy the authorization code (or the full URL of the page after the redirect) and paste it here:",
  openGoogleSignIn: "Open Google sign-in page",
  copyLink: "Copy link",
  linkCopied: "Link copied",
  codePlaceholder: "Paste the code or the full callback URL…",
  confirmCode: "Confirm code",
  cancel: "Cancel",
  newAccountPlaceholder: "Name for the new account (e.g. Work Ultra)",
  addViaLink: "+ Add account via link",
};

export type I18nKey = keyof typeof en;

const ru: Record<I18nKey, string> = {
  sectionTitle: "Antigravity Pool — аккаунты",
  sectionDescription:
    "Пул аккаунтов Google Antigravity (agy): чаты по очереди распределяются между аккаунтами, квоты видны сразу, а при исчерпании лимита работа переходит на другой аккаунт.",
  intro:
    "распределяет новые чаты BB по очереди между несколькими аккаунтами Google Antigravity. Каждый аккаунт хранит свой вход в отдельном слоте, а скиллы, плагины, MCP-серверы, AGENTS.md и история чатов (~/.gemini) общие. Когда у аккаунта кончается квота, ответ автоматически продолжается на другом аккаунте.",
  loading: "Проверяю аккаунты Antigravity на подключённых машинах…",
  refreshStatus: "Обновить статус",
  noHostsWithAgy:
    "Ни на одной подключённой машине нет Antigravity CLI (agy). Установите agy на машину, подключённую к BB, войдите командой `agy` и нажмите «Обновить статус».",
  mainAccountCli: "Основной аккаунт (CLI)",
  neverUsed: "ещё не использовался",
  signedIn: "Авторизован",
  signedOut: "Не авторизован",
  systemCli: "Системный CLI",
  isolatedSlot: "Изолированный слот",
  paused: "На паузе",
  limitUntil: "Лимит до {time}",
  nextChat: "Следующий чат",
  chats: "Чатов",
  excludedTemporarily: "Временно исключён из очереди: {reason}",
  clearLimit: "Сбросить лимит",
  makeNext: "Сделать следующим",
  pause: "Поставить на паузу",
  enable: "Включить в ротацию",
  checkQuotas: "Проверить квоты",
  relogin: "Перевойти по ссылке",
  remove: "Удалить",
  confirmRemove: "Нажмите ещё раз для удаления",
  hostError: "Ошибка связи с хостом: {error}",
  hostNoResponse: "Нет ответа от хоста",
  hostOffline: "Машина не в сети",
  agyInstalled: "agy установлен",
  agyMissing: "agy не найден",
  activeInRotation: "Активных аккаунтов в ротации",
  of: "из",
  assignedChats: "Привязано чатов",
  refreshQuotas: "Обновить квоты",
  importSystem: "Импортировать системный agy",
  emptyPool:
    "В пуле пока нет аккаунтов. Нажмите «Импортировать системный agy», чтобы добавить аккаунт, в который уже выполнен вход в agy, или «Добавить аккаунт по ссылке», чтобы войти в другой аккаунт Google.",
  googleSignInFor: "Вход в Google для «{label}» ({id})",
  signInSteps:
    "1. Откройте ссылку ниже и войдите в аккаунт Google, который хотите добавить. 2. Скопируйте код авторизации (или полный адрес страницы после перехода) и вставьте сюда:",
  openGoogleSignIn: "Открыть страницу входа Google",
  copyLink: "Скопировать ссылку",
  linkCopied: "Ссылка скопирована",
  codePlaceholder: "Вставьте код или полный адрес страницы после входа…",
  confirmCode: "Подтвердить код",
  cancel: "Отмена",
  newAccountPlaceholder: "Название нового аккаунта (например, Рабочий Ultra)",
  addViaLink: "+ Добавить аккаунт по ссылке",
};

export type Locale = "en" | "ru";

/** Russifier translates BB's chrome in place; its work shows on BB's own button labels. */
function russifierActive(): boolean {
  try {
    if (globalThis.localStorage?.getItem("bb-plugin-ru:enabled") === "off") return false;
  } catch {}
  const labels =
    globalThis.document?.querySelectorAll(
      '[data-sidebar="sidebar"] button[aria-label], header button[aria-label]',
    ) ?? [];
  return Array.from(labels)
    .slice(0, 12)
    .some((button) => /[А-Яа-яЁё]/.test(button.getAttribute("aria-label") ?? ""));
}

export function detectLocale(): Locale {
  const lang = globalThis.document?.documentElement?.lang ?? "";
  if (lang.toLowerCase().startsWith("ru")) return "ru";
  return russifierActive() ? "ru" : "en";
}

export function t(
  key: I18nKey,
  vars?: Record<string, string | number>,
  locale: Locale = detectLocale(),
): string {
  let text = (locale === "ru" ? ru : en)[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

function subscribe(listener: () => void): () => void {
  const id = window.setInterval(listener, 1500);
  return () => window.clearInterval(id);
}

/** Re-render when the detected language changes (Russifier loads after plugins). */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, detectLocale, () => "en");
}
