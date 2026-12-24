# Recovery

More, "System test" checks Drive, backup and restore at any time. The steps marked "live: no" are covered by automated tests or written from the code, and have not been carried out on the real installation yet.

## The main address is down, but Google works (live: no)

The relay in `fallback/` is a second way in on another host. It talks to the Google engine directly, so it needs neither Cloudflare nor its database.

Before you need it: open `/connect/recovery` on the main address, create a key and keep it in a password manager, and save the second address shown there. During an outage, open the second address and enter the key. You can see and start tasks, approve, stop and resume. MCP apps that accept a fixed header (Claude Code, Gemini CLI and others) can use `<second address>/mcp` with `Authorization: Bearer axr1_...`.

Not there: YouTube and Gmail (their sign-in lives in the main gateway), settings, credentials, and the claude.ai and ChatGPT connectors (they need OAuth). Background work does not need either address, because Google starts it. Work that uses the free Cloudflare AI pauses while Cloudflare is down.

A key is shown once, is valid for 30 to 365 days and can be removed at once on the same page. Every use is written to the engine's log. The relay stores nothing.

To run your own copy on any computer with Node 22: `npm ci --ignore-scripts && npm run build && node fallback/server.mjs`. To put it on Vercel, deploy `fallback/vercel/` with `RELAY_URL` set to the address of the relay file of a live build: `/relay/<SHA-256 of dist/relay.js>.mjs`. The build checks the hash.

## Google and Cloudflare are both gone (tested on another computer, not with the owner's data)

Make a portable copy now and then: Vault, "Portable copy". It is one encrypted file, and any computer can continue from it. See [PORTABLE.md](PORTABLE.md).

## Google connection lost, or the engine does not answer (live: no)

The gateway checks the engine every 10 minutes, restores a missing schedule and runs waiting work if Google is late. If the dashboard still cannot load:

1. More, "Reconnect Google" (also shown on the error page).
2. Follow the steps in the **same** Apps Script project. Google lets a script open only files it created, so a new project cannot see the old workspace folder.

This makes a new signing key. Tasks, memory and backups stay.

If the old Apps Script project is gone, the files are still in your Drive under "AI Autonomous Workspace". Install a new engine, then ask an agent that can reach your Drive to copy across what you need.

## Continue a project without this program (live: no)

Each project with work has a folder in Drive under "AI Autonomous Workspace", projects. Give its files to any AI: PROJECT_CONTEXT.md says what it is about, CURRENT_STATE.json and TASK_QUEUE.json what is open, LESSONS_LEARNED.md what failed before. RECOVERY_MANIFEST.json lists the SHA-256 of every file and the newest backups.

## When Claude Pro ends

Nothing has to be done. Give goals on the first page of the dashboard, or from any other connected app. Agents use only the free model and pause when its daily quota ends.

## A bad engine version (live: no)

The engine keeps its previous version and starts it if the new one does not load. The gateway does not offer the failed version again.

## Restore the workspace (live: rehearsed every week into spare files, never over the real state)

More, Backups, "Check", then "Restore". A safety copy of the present state is made first. Tasks that were running go back into the queue.

## Restore a repository (live: yes, in this repository)

The same page. Files go to a new branch named `restore/...`, so nothing is overwritten. Workflow files are left out, because the GitHub App may not change them. Repositories with more than 400 files must be restored from the zip in Drive with git.

## Lost passphrase, or an expired setup link (live: no)

The passphrase cannot be read back. Whoever controls the Cloudflare account can set a new one:

1. Make a random code of at least 40 letters and digits, and its SHA-256 in hexadecimal. In a terminal: `printf %s "$CODE" | sha256sum`.
2. In Cloudflare, D1, database `uaiw`, Console, run the following with your hash:

   ```sql
   DELETE FROM settings WHERE key = 'owner_hash';
   DELETE FROM sessions;
   INSERT OR REPLACE INTO settings VALUES ('claim', json_object('hash', 'YOUR_HASH', 'expires', (unixepoch() + 86400) * 1000), unixepoch() * 1000);
   ```

3. Within a day, open `https://uaiw.pawansatoshi.workers.dev/setup#YOUR_CODE` and choose a new passphrase.

Connected apps keep working. Remove any you do not know in "Connect AI apps".

## Continue the engineering work

Read [ENGINEERING-CHECKPOINT.md](../ENGINEERING-CHECKPOINT.md), then [DEPLOYMENT.md](DEPLOYMENT.md).

## Offline state recovery (Sovereign integration)

For small state folders, the portable Python runtime can create and restore a local archive without contacting the gateway, Google Drive or an AI provider. From the repository root:

```sh
python3 -m compute.engine.offline_backup save /path/to/state /separate/backup.xz
python3 -m compute.engine.offline_backup restore /separate/backup.xz /new/restore-folder SHA256_FROM_SAVE
```

Keep the printed SHA-256 separately in a trusted location. The archive is compressed, not encrypted; use owner-controlled encrypted storage for private data. Restore requires a new destination and rejects checksum mismatch. Do not archive active writers without first quiescing them. This is state-folder recovery, not a complete system image. Automated component tests passed on PR 47; combined integration and real outage rehearsal remain pending.
