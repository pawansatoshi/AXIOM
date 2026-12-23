# Deployment and free limits

## How a build goes live

1. A push starts "Test and publish build" in GitHub Actions: build, type check, all tests.
2. If everything passes, the finished gateway file is sent to the `uaiw-relay` Worker. GitHub proves its identity with a short-lived token, so no key is stored.
3. The file is read from the relay's database, its SHA-256 is compared with the one in the build log, and it is uploaded to `uaiw-staging` and `uaiw`. This step is done by an AI agent with access to the Cloudflare account, on purpose: a push alone cannot change the live workspace.
4. The gateway contains the matching engine. The running engine receives it, signed, within about 10 minutes.
5. Changing `deploy/live.txt` starts "Live checks", which test the deployed addresses.

To undo a deployment, open the Worker in Cloudflare, Deployments, and choose the earlier version.

## What exists in Cloudflare

| Name | Purpose |
| --- | --- |
| `uaiw` (Worker and D1) | Live gateway, checks the engine every 10 minutes |
| `uaiw-staging` (Worker and D1) | Throwaway copy for sign-in tests, holds no real data |
| `uaiw-relay` (Worker and D1) | Receives tested builds |

Settings of the Worker: D1 as `DB`, Workers AI as `AI`, secret `MASTER_KEY`, and the variables `PUBLIC_ORIGIN`, `CI_REPOSITORY`, `CI_OWNER_ID`, `GOOGLE_CLOUD_PROJECT`, `ENVIRONMENT`. Keep `MASTER_KEY` when uploading. If it is lost, connect Google and GitHub again. Tables are in `gateway/migrations/`. Apply new migrations before uploading the Worker.

## Free limits

| Service | Free limit | What the workspace does |
| --- | --- | --- |
| [Apps Script](https://developers.google.com/apps-script/guides/services/quotas) | 90 minutes of scheduled runtime a day, 6 minutes a run, 20,000 web requests a day | Starts no new work after 75 minutes, saves a checkpoint and continues later |
| [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 requests a day | Limits each app to 120 requests a minute |
| [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) | 10,000 neurons a day | Stops at 7,000 |
| [YouTube Data API](https://developers.google.com/youtube/v3/determine_quota_cost) | A daily quota per project, no billing account needed | Uses only cheap read calls, and says so when the quota is used up |
| Google Drive | Storage of the account | Keeps 14 state backups and 5 of each repository, and only stores a repository that changed. Repository backups stop at 4 GB, or when the whole Google storage is 85% full. |

The Cloudflare account was confirmed to be on the Free plan on 2026-12-23: it refused a paid-only setting with error 100328. On that plan, use beyond the limit is refused, not billed.

Google Cloud Run and Cloud Scheduler need a billing account even for their free share, so they are not used. The Google Cloud part of the workspace reads projects, services and billing status. The computing on Google happens in Apps Script.
