# Antigravity Account Pool for BB

[Русский](README.ru.md)

A [BB](https://getbb.app) agent provider for **Google Antigravity** (`agy`) that pools several Google accounts behind one provider. New chats rotate between your accounts, each account keeps its own sign-in, quotas are visible live, and when an account runs out of quota in the middle of a reply, the reply continues on another account in the same conversation.

> [!NOTE]
> This is a community plugin. It is not affiliated with or endorsed by Google. It only runs the official `agy` CLI on your own machines with your own accounts; it never reads, copies or sends your credentials anywhere.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Settings screen](#settings-screen)
- [CLI reference](#cli-reference)
- [Models and reasoning levels](#models-and-reasoning-levels)
- [Files and environment](#files-and-environment)
- [Security notes](#security-notes)
- [Platform support](#platform-support)
- [Troubleshooting](#troubleshooting)
- [Update and uninstall](#update-and-uninstall)
- [Development](#development)
- [License](#license)

## Features

- **One provider, many accounts.** BB shows a single "Antigravity Pool" provider (plugin id `antigravity-account-pool`); behind it sit as many Google accounts as you add.
- **Round-robin rotation with pinning.** Every new BB chat gets the next healthy account and stays on it for its whole life, so the conversation history and caches stay consistent.
- **Zero-config first account.** The account you are already signed in to in the `agy` CLI is imported automatically — no second login.
- **Isolated sign-in per extra account.** Each additional account signs in through the official Google OAuth flow (`agy acp --login`) into its own slot. Only the credential store is isolated; your skills, MCP servers, plugins, `AGENTS.md`, SSH keys, git config and chat history stay shared.
- **Live quotas.** The plugin runs `agy usage` per account and shows the five-hour and weekly limits for each model group.
- **Automatic mid-turn failover.** If a turn fails with a quota error (`429`, `RESOURCE_EXHAUSTED`, "rate limit", …), the account goes on cooldown, a healthy account starts, the same conversation is reloaded, and the prompt is retried — the chat does not break.
- **Several machines.** Each BB host has its own pool; the settings screen and the CLI manage all connected hosts.
- **English and Russian UI.** The settings screen follows BB's interface language.

## Requirements

| What | Details |
|---|---|
| BB | `>= 0.46` (plugin SDK `>= 0.6.49`) |
| Antigravity CLI | `agy` installed on the BB host that runs the agent, found in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` or on `PATH`. See the [Antigravity getting started guide](https://antigravity.google/docs/getting-started). |
| Google accounts | At least one Google account with Antigravity access. The pool is most useful with two or more accounts that have their own quotas (for example, several Ultra subscriptions). |
| OS | macOS, Linux or Windows (see [Platform support](#platform-support)). |

## Install

Install from the BB plugin store: open **Plugins**, search for **Antigravity Account Pool** and press **Install**. Or from the command line:

```sh
bb plugin install antigravity-account-pool@bb-community
```

Or straight from GitHub:

```sh
bb plugin install git:https://github.com/VKirill/bb-plugin-antigravity-pool.git@^0.1.0
```

BB builds the plugin and starts it. Check that it is running:

```sh
bb plugin list | grep antigravity-account-pool
```

> [!TIP]
> The plugin also needs `agy` on every BB **host** where you want to run Antigravity chats. Install the CLI and sign in once with `agy` in a terminal on that machine.

## Quick start

1. **Sign in to `agy` once** in a terminal on the host: run `agy` and finish the Google sign-in.
2. **Open BB Settings → "Antigravity Pool — accounts".** On first load the plugin imports the CLI account as `account-1` ("Main account (CLI)"). If it does not, press **Import system agy**.
3. **Add a second account.** Type a name (optional) and press **+ Add account via link**. Open the Google link, sign in to the other Google account, copy the authorization code (or the whole URL of the page you land on) and paste it into the field, then press **Confirm code**. The link stays valid for 10 minutes.
4. **Repeat** for more accounts: there is no limit, every new one becomes `account-3`, `account-4`, and so on, and joins the rotation as soon as its sign-in is confirmed.
5. **Start a chat** with the **Antigravity Pool** provider. Each new chat takes the account marked **Next chat**.

> [!TIP]
> **Adding many accounts.** Sign-ins run one at a time per machine: finish the current one before starting the next, because a new sign-in cancels the unfinished one. Add each Google account only once — the plugin cannot tell that two slots belong to the same Google account, and two slots of one account share one quota. Accounts are per machine: add them on every BB host that runs Antigravity chats.

The same steps from the command line:

```sh
bb agy-pool import                    # register the signed-in agy CLI account
bb agy-pool login --label "Work"      # prints a Google sign-in link
bb agy-pool code "<code-or-url>"      # finish the sign-in
bb agy-pool status                    # accounts, quotas and the next account
```

## How it works

```mermaid
flowchart LR
  A[New BB chat] --> B{Chat already pinned?}
  B -- yes, account healthy --> C[Pinned account]
  B -- no / account unavailable --> D[Next healthy account in rotation]
  D --> C
  C --> E[ACP shim]
  E --> F[agy acp with account HOME]
  F -- quota error --> G[Cooldown account, start next one, reload session, retry prompt]
  G --> F
```

### 1. Accounts

There are two kinds of accounts:

| Kind | Where its sign-in lives | How it is added |
|---|---|---|
| **System CLI** (`useSystemHome: true`) | Your normal `HOME`, exactly as `agy` uses it | Imported automatically on first run, or with **Import system agy** / `bb agy-pool import` |
| **Isolated slot** | `~/.agy-pool/accounts/<id>/home/` | **Add account via link** / `bb agy-pool login` |

There can be one System CLI account and any number of isolated slots. Account ids are `account-1`, `account-2`, …

### 2. Shadow home for isolated accounts

`agy` stores its sign-in under `HOME`. To give each extra account its own sign-in without breaking your setup, the plugin builds a **shadow home** per slot and starts `agy` with `HOME` pointing to it:

```tree
~/.agy-pool/accounts/account-2/home/
├── .gemini -> ~/.gemini          # macOS: shared whole (skills, MCP servers, plugins, AGENTS.md, conversations)
├── .ssh -> ~/.ssh                # shared
├── .gitconfig -> ~/.gitconfig    # shared
├── workspace -> ~/workspace      # shared (every top-level entry of ~ is linked)
└── Library/                      # macOS only
    ├── Keychains/login.keychain-db       # ISOLATED: own keychain for this account
    ├── Preferences/                      # linked, except com.apple.security* (isolated)
    └── Application Support/
        ├── antigravity/                  # ISOLATED
        └── …                             # everything else linked
```

On Linux and Windows `agy` keeps the sign-in in a file, `~/.gemini/antigravity-cli/antigravity-oauth-token`, instead of a keychain. The plugin starts isolated accounts with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, and the slot gets a real `.gemini` folder whose entries all link to your real `~/.gemini` except that one file:

```tree
~/.agy-pool/accounts/account-2/home/.gemini/       # Linux and Windows
├── skills -> ~/.gemini/skills                     # shared (every entry is linked)
└── antigravity-cli/
    ├── conversations -> ~/.gemini/antigravity-cli/conversations   # shared
    ├── settings.json -> …                                         # shared
    └── antigravity-oauth-token                    # ISOLATED: this account's sign-in
```

- **Linux:** `~/.config/antigravity` and `~/.local/share/antigravity` are isolated too; `XDG_CONFIG_HOME` and `XDG_DATA_HOME` point into the slot.
- **Windows:** `USERPROFILE`, `APPDATA` and `LOCALAPPDATA` point into the slot, and the `antigravity` folders in `AppData\Roaming` and `AppData\Local` are isolated. Windows does not let normal users create symlinks, so folders are linked with junctions and files with hard links; neither needs administrator rights.

Every account therefore sees the same conversations. This is what makes failover possible: another account can load the same session. **Remove** deletes only the slot's own files and links, never what the links point to.

### 3. Rotation and pinning

An account is **eligible** for new chats when it is enabled, signed in, not on cooldown, and its Gemini quota is not at 0% (the pool serves Gemini models only, so a Claude/GPT quota does not count).

- A **new chat** takes the eligible account at the rotation pointer, and the pointer moves to the next account.
- The chat is then **pinned** to that account (by BB thread id and by provider session id). Later turns and resumed chats use the same account.
- If the pinned account becomes unavailable (paused, signed out, on cooldown), the chat moves to the next eligible account and is pinned there.
- If **no** account is eligible, the plugin falls back to the first enabled, signed-in account, so the chat still starts and you see the real error from Google.
- **Make next** moves the rotation pointer to a chosen account.

Up to 2000 chat bindings are kept; the oldest are dropped first.

### 4. Quotas

**Refresh quotas** (or `bb agy-pool check`) runs `agy usage` for each account and stores the result, for example:

| Group | Window | Left |
|---|---|---|
| Gemini Models | Five Hour Limit | 86% |
| Gemini Models | Weekly Limit | 73% |
| Claude and GPT models | Five Hour Limit | 100% |

If a Gemini window is at 0%, the account goes on cooldown until the earliest reset time that `agy usage` reports (or for 15 minutes if it reports none). Quotas are refreshed when you ask for them, not on a timer.

### 5. Mid-turn failover

Every Antigravity process is started through a small ACP shim, `~/.agy-pool/bin/acp-stdio-shim.mjs`. The plugin writes it on start and updates it when the plugin changes. The shim sits between BB and `agy` and remembers the `initialize` parameters, the session parameters and the config options of the current session.

When a `session/prompt` fails with a quota error, the shim:

1. Puts the current account on cooldown in `pool.json`. The cooldown length comes from the error text ("retry in 12 minutes") or defaults to 15 minutes.
2. Picks the first enabled, signed-in account that is not on cooldown and has not been tried for this prompt.
3. Stops the old `agy` process and starts a new one with that account's `HOME`.
4. Sends `initialize`, then `session/load` with the **same session id** (falling back to `session/new` if loading fails), and replays the saved config options.
5. Re-sends the failed prompt and re-pins the chat to the new account.

BB keeps seeing the original session id, so the chat continues without a visible break. If every account has been tried, the original error is returned to BB.

### 6. Several hosts

The plugin has three parts:

| Part | File | Runs on | Job |
|---|---|---|---|
| Server | `server.ts` | BB server | Registers the provider, the `bb agy-pool` CLI and the RPC used by the settings screen; forwards calls to hosts |
| Host | `host.ts`, `lib/` | Every BB host | Keeps the pool (`~/.agy-pool`), runs `agy`, picks the account for each chat, maps model + reasoning level to an `agy` model id |
| App | `app.tsx`, `i18n.ts` | BB UI | Settings screen and provider icon |

Each host has its own independent pool. CLI commands that change something run on the host given with `--host <id>`; without it they pick the first connected host that has `agy`.

## Settings screen

Open **BB Settings → Antigravity Pool — accounts**. For every connected host with `agy` you see the host card and its accounts. Each account shows the **Google email** it is signed in to, so you can tell the accounts apart. The plugin learns the email from the line `agy` writes to its own log when it starts (`--log-file` for the quota check); it reads nothing from the keychain or the sign-in file.

| Control | What it does |
|---|---|
| **Refresh quotas** | Runs `agy usage` for every account on the host |
| **Import system agy** | Adds (or refreshes) the account signed in to the `agy` CLI |
| **+ Add account via link** | Starts Google sign-in for a new isolated account |
| **Confirm code / Cancel** | Finishes or cancels the pending sign-in |
| **Make next** | The next new chat will use this account |
| **Pause / Add to rotation** | Takes the account out of rotation or puts it back; pinned chats move on to other accounts |
| **Check quotas** | Runs `agy usage` for this account only |
| **Clear limit** | Removes a cooldown early |
| **Sign in again** | Repeats Google sign-in for an isolated account (for example after it was signed out) |
| **Remove** | Click twice. Removes the account and its chat bindings; for an isolated account it also deletes its slot, including the stored sign-in |

Badges on each account: **Signed in / Signed out**, **System CLI / Isolated slot**, **Paused**, **Limited until …**, **Next chat**, plus the number of pinned chats and the last use time.

## CLI reference

All commands accept `--host <host-id>` and `--json` (machine-readable output).

| Command | Description |
|---|---|
| `bb agy-pool status` | Accounts, flags, quotas, pending sign-in and problems on every host (aliases: `list`, `accounts`) |
| `bb agy-pool check [account-id]` | Refresh quotas for all accounts or one |
| `bb agy-pool import [--label <name>]` | Register the signed-in `agy` CLI account |
| `bb agy-pool login [--id <account-id>] [--label <name>]` | Print a Google sign-in link for a new account, or for an existing isolated account with `--id` |
| `bb agy-pool code <code-or-url>` | Finish the pending sign-in with the code or the full callback URL |
| `bb agy-pool cancel` | Cancel the pending sign-in |
| `bb agy-pool next <account-id>` | Make the account next in rotation |
| `bb agy-pool enable <account-id>` | Put the account back into rotation |
| `bb agy-pool disable <account-id>` | Pause the account |
| `bb agy-pool clear-quota <account-id>` | Remove the cooldown |
| `bb agy-pool remove <account-id>` | Remove the account (and the slot of an isolated account) |

Example output:

```text
Host: Mac mini (host_abc123) — connected
  Antigravity CLI: /Users/me/.local/bin/agy
  Pool directory: /Users/me/.agy-pool · Threads assigned: 14
  Accounts (2):
    - account-1 (Main account (CLI)) [signed_in, enabled, system-cli] · threads: 7
      quotas: Gemini Models Weekly Limit Remaining: 73% | Gemini Models Five Hour Limit Remaining: 86%
    - account-2 (Work) [signed_in, enabled, isolated, NEXT] · threads: 7
```

## Models and reasoning levels

The provider offers a curated Gemini-only list. Pick the reasoning level with BB's normal reasoning control; the plugin turns model + level into the concrete `agy` model id (for example `gemini-4-neon` + **High** → `gemini-4-neon-high`).

| Model | Reasoning levels | Default |
|---|---|---|
| Gemini 4 Neon (default model) | Low, Medium, High, Extra High | High |
| Gemini 4 Carbon | Low, Medium, High | Medium |
| Gemini Helium | Low, Medium, High, Extra High | High |
| Gemini 4 Hydrogen | Low, Medium, High, Extra High | Medium |

A level the model does not support is mapped to the nearest one (`max` → Extra High or High, `none`/`minimal` → Low).

Permission modes: **Accept edits** and **Full access**.

## Files and environment

| Path | Content |
|---|---|
| `~/.agy-pool/pool.json` | Accounts, rotation pointer, quotas, cooldowns and chat bindings (mode `0600`) |
| `~/.agy-pool/accounts/<id>/home/` | Shadow home of an isolated account |
| `~/.agy-pool/bin/acp-stdio-shim.mjs` | Failover shim, rewritten by the plugin when needed |

Set `BB_AGY_POOL_DIR` in the BB host environment to keep the pool somewhere other than `~/.agy-pool`.

The plugin starts `agy` with these variables: `HOME` (real or shadow home), `BB_AGY_POOL_DIR`, `BB_AGY_ACCOUNT_ID`, `BB_AGY_REAL_HOME`, `BB_AGY_REAL_ENV` (host values the failover shim restores when it switches accounts) and `BB_AGY_THREAD_ID`. Isolated accounts on Linux and Windows also get `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, plus `XDG_CONFIG_HOME` / `XDG_DATA_HOME` on Linux or `USERPROFILE` / `APPDATA` / `LOCALAPPDATA` on Windows.

<details>
<summary>Which <code>agy</code> binary is started</summary>

The host prefers an ACP wrapper named `agy_acp_server.par` if it finds one in `~/.local/bin`, `~/.local/opt/agy-acp-server` or on `PATH`, and runs it with `--stdio`. Otherwise it runs `agy acp --stdio`. Both are started through the failover shim with the Node.js binary that runs the BB host. Most users have only `agy`, and that is enough.

</details>

## Security notes

> [!IMPORTANT]
> Read this before adding accounts on a shared machine.

- The plugin **never extracts** credentials from your Keychain or config files. Every sign-in is done by `agy` itself through Google's official OAuth page.
- On Linux and Windows the sign-in of an isolated account is a plain file in its slot (`.gemini/antigravity-cli/antigravity-oauth-token`), just as `agy` stores the main account's sign-in there. It is protected only by file permissions.
- On macOS each isolated slot gets its **own keychain** at `~/.agy-pool/accounts/<id>/home/Library/Keychains/login.keychain-db`. It is created with an **empty password** and unlocked automatically, because `agy` runs unattended. It is protected by file permissions (`0700` directories) and your macOS user account, not by a password. Anyone who can read your home directory can read those tokens.
- Your real login keychain and your real `com.apple.security*` preferences are never modified.
- `pool.json` holds no secrets: only account ids, labels, Google emails, quota numbers and chat bindings.
- **Remove** deletes an isolated slot, including its keychain. It does not sign the account out on Google's side; revoke access in your Google account settings if needed.
- Using several accounts to work around per-account limits may conflict with the Antigravity / Google terms for your plan. You are responsible for using accounts you are allowed to use.

## Platform support

| Platform | Status |
|---|---|
| macOS | Supported and tested (isolated keychain per account) |
| Linux | Supported (own sign-in file per account) |
| Windows | Supported since 0.2.3 (own sign-in file per account, junctions instead of symlinks, no administrator rights needed) |

> [!WARNING]
> **Linux, versions before 0.2.3:** extra accounts shared the main account's sign-in file, so signing in a new account replaced the main sign-in. After updating, press **Sign in again** on each extra Linux account. If the main account then shows the wrong Google account, run `agy` in a terminal and sign in again.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Settings say no machine has `agy` | Install `agy` on a host connected to BB, make sure it is in one of the searched folders or on `PATH`, then press **Refresh status** |
| "The system agy account is not signed in" | Run `agy` in a terminal on that host and finish the sign-in, then **Import system agy** |
| "did not print a sign-in link within 15s" | Check that `agy acp --login` works in a terminal on the host; update `agy` |
| "No sign-in is in progress" | The sign-in expired (10 minutes) or the host restarted. Start it again |
| "Sign-in was not confirmed" | The code was wrong or already used. Start the sign-in again and paste the newest code or the full callback URL |
| An account shows **Signed out** | Isolated account: **Sign in again**. System account: run `agy` in a terminal |
| An account stays **Limited** after its quota came back | Press **Clear limit** or **Check quotas** |
| All accounts limited | Chats still start on the first signed-in account and show Google's error; wait for the reset or add an account |

Plugin logs:

```sh
bb plugin logs antigravity-account-pool
```

## Update and uninstall

```sh
bb plugin update antigravity-account-pool
bb plugin uninstall antigravity-account-pool
```

Uninstalling does not touch `~/.agy-pool` (accounts and isolated sign-ins). Delete that folder yourself if you no longer need it.

## Development

```sh
npm install
npm run typecheck
npm test            # node:test suite: rotation, quotas, shadow home, failover shim
npm run build       # bb plugin build → dist/
```

Project layout:

```tree
├── server.ts            # provider declaration, RPC, `bb agy-pool` CLI
├── host.ts              # host RPC handlers + ACP provider bridge (model/effort mapping, account env)
├── app.tsx              # settings screen and provider icon
├── i18n.ts              # English / Russian UI strings
├── contract.ts          # zod RPC contracts shared by server, host and app
├── lib/
│   ├── account-pool.ts      # pool state, rotation, quotas, OAuth sign-in, shadow home
│   ├── shim-source.ts       # failover ACP shim written to ~/.agy-pool/bin
│   ├── host-launch-spec.ts  # picks agy / agy_acp_server.par and wraps it with the shim
│   └── model-catalog.ts     # curated models and reasoning-level mapping
└── tests/account-pool.test.mjs
```

Issues and pull requests: <https://github.com/VKirill/bb-plugin-antigravity-pool/issues>

## License

[Apache License 2.0](LICENSE).
