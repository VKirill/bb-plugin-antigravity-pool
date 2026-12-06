# bb-plugin-antigravity-pool

Multi-account Google Antigravity (`agy`) ACP provider for [BB](https://getbb.dev) with round-robin thread rotation, isolated per-account auth, live `agy usage` quota tracking, and transparent mid-turn failover.

## How It Works

1. **Zero-config Account #1 (`system-cli`):** On first run, the plugin registers your currently signed-in `agy` CLI account as `account-1` (`useSystemHome: true`) — no re-login and no Keychain secret extraction.
2. **Isolated Shadow-Home for Account #2, #3, …:** Additional Google Antigravity Ultra accounts authenticate cleanly via official Google OAuth (`agy acp --login`) inside `~/.agy-pool/accounts/account-N/home/`:
   - Symlinks `~/.gemini` (skills, MCP servers, plugins, `AGENTS.md`, shared conversations), `.ssh`, `.gitconfig`, `.bb-machines`, and `workspace` from your real `$HOME`.
   - Isolates **only** the credential store (`Library/Keychains/login.keychain-db` auto-unlocked + `Library/Preferences/com.apple.security*` + `Library/Application Support/antigravity` on macOS; `.config/antigravity` + `.local/share/antigravity` on Linux).
3. **Round-Robin + Thread Pinning:** Each new BB thread receives the next healthy account in rotation and stays pinned to it (`~/.agy-pool/pool.json`).
4. **Live Quotas & Mid-Turn Failover:** Runs `agy usage` per account to display 5-hour and weekly percentages for Gemini and Claude/GPT models. If an active turn hits `429` / `RESOURCE_EXHAUSTED` / quota errors, `~/.agy-pool/bin/acp-stdio-shim.mjs` puts the exhausted account on cooldown, boots a healthy account, reloads the exact same `sessionId` from shared `~/.gemini/antigravity-cli/conversations/`, and retries the prompt seamlessly.

## CLI Commands

```bash
bb agy-pool status                          # List accounts, rotation pointer, and live quotas
bb agy-pool check [account-id]              # Refresh agy usage quotas
bb agy-pool import [--label "Ultra 1"]      # Register system agy CLI account
bb agy-pool login [--label "Ultra 2"]       # Generate Google OAuth URL for a new account
bb agy-pool code "<code-or-callback-url>"   # Finish Google OAuth login
bb agy-pool cancel                          # Cancel pending login
bb agy-pool next <account-id>               # Make account next in rotation
bb agy-pool enable|disable <account-id>     # Enable or pause account
bb agy-pool clear-quota <account-id>        # Clear temporary quota cooldown
bb agy-pool remove <account-id>             # Remove account from pool
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```
