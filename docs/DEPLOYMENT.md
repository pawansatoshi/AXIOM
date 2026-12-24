# Deployment and free limits

## How a build goes live

1. A push starts "Test and publish build" in GitHub Actions: build, type check, all tests.
2. If everything passes, the finished gateway file is sent to the `uaiw-relay` Worker. GitHub proves its identity with a short-lived token, so no key is stored.
3. The owner starts "Deploy the gateway", see below. It puts `main` on `uaiw-staging`, checks it, then on `uaiw`, and checks again. If a check fails, the earlier version comes back by itself. A push alone never changes the live workspace. An AI agent with access to the Cloudflare account can do the same by hand from the relay's database, after comparing the SHA-256 with the build log.
   `/health` names the commit that is live.
4. The gateway contains the matching engine. The running engine receives it, signed, within about 10 minutes.
5. Changing `deploy/live.txt` starts "Live checks", which test the deployed addresses.

## Deploy without any AI subscription

Set up once, on a phone or computer:

1. Open [this Cloudflare page](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%5D&accountId=%2A&zoneId=all&name=AXIOM%20deploy). The only permission it asks for is Workers Scripts, Edit. Choose your account, then continue and create the token. Cloudflare shows it once. This permission covers every Worker in the account, so treat the token like a password.
2. Open [the repository's secrets](https://github.com/pawansatoshi/AXIOM/settings/secrets/actions/new). Name `CLOUDFLARE_API_TOKEN`, paste the token, save. Never paste it into a chat.

After that, for each release: open [Deploy the gateway](https://github.com/pawansatoshi/AXIOM/actions/workflows/deploy.yml), tap **Run workflow**, keep `main`. It takes a few minutes.

The script changes only the code. Databases, secrets, settings and schedules of the Workers stay. A release with a new file in `gateway/migrations/` needs that file applied first.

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
