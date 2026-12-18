## What you get

- **One provider for many Google accounts.** BB shows a single Antigravity Account Pool provider. Behind it sit as many Google Antigravity accounts as you add.
- **Chats spread in turn.** Every new chat takes the next account that still has quota and stays pinned to it, so its history stays in one place. You can pause an account or choose which one goes next.
- **No broken replies at the limit.** When a reply fails with a quota error, the account goes on cooldown, another account starts, the same conversation is reloaded and the prompt is sent again.
- **Quotas in one screen.** Settings show the 5-hour and weekly limits for Gemini and Claude/GPT models on every account, on every connected machine.
- **English and Russian interface.** The settings screen follows BB's language.

## How accounts are added

The account you are already signed in to in the `agy` CLI joins the pool on its own. Every other account signs in through Google's own sign-in page: open the link, sign in, paste the code back. The plugin never reads or copies passwords or tokens.

Each extra account gets its own folder with a separate credential store. Everything else is shared through links to your real home folder: skills, MCP servers, plugins, `AGENTS.md`, SSH keys, git settings and the Antigravity conversation history. Shared history is what lets another account pick up the same conversation.

## Models

A curated Gemini list: Gemini 4 Neon, Gemini 4 Carbon, Gemini Helium and Gemini 4 Hydrogen. You choose the reasoning level with BB's own control, from Low to Extra High.

## Command line

`bb agy-pool status` lists accounts, quotas and the next account. Other commands add accounts (`import`, `login`, `code`), refresh quotas (`check`) and change the rotation (`next`, `enable`, `disable`, `clear-quota`, `remove`). Every command takes `--host` and `--json`.

## Requirements

- The Google Antigravity CLI (`agy`) installed and signed in on each BB host that runs these chats.
- Your own Google accounts with Antigravity access. The pool helps most with two or more accounts that each have their own quota.
- macOS, Linux or Windows. Extra accounts work on all three, with no administrator rights needed.

## Good to know

- On macOS each extra account gets its own keychain with an empty password, unlocked automatically so `agy` can run unattended. File permissions and your macOS user protect it.
- On Linux and Windows `agy` keeps each account's sign-in in a file inside that account's folder, protected by file permissions.
- Removing an account deletes its folder and stored sign-in, but does not sign it out on Google's side.
- Check that using several accounts is allowed by the terms of your Antigravity plan.

Full documentation in English and Russian: https://github.com/VKirill/bb-plugin-antigravity-pool
