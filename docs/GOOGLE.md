# YouTube and Gmail

The gateway connects to YouTube and Gmail with **your own OAuth client** in your existing Google Cloud project. The Google Apps Script engine is not needed for this. Everything here works on a phone.

Return address for the OAuth client: `https://uaiw.pawansatoshi.workers.dev/connect/google/callback`

## Connect

1. In your existing project, check that these APIs are on: [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com), [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com), [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). They need no billing account.
2. Open [your OAuth clients](https://console.cloud.google.com/auth/clients) and choose the client of type **Web application**. A Desktop client cannot be used: if you only have that, create a Web application client in the same project.
3. Add the return address above under Authorized redirect URIs. Google says a change can take five minutes to a few hours.
4. Tap **Add secret** and copy the new secret. Google shows it once.
5. Open `https://uaiw.pawansatoshi.workers.dev/connect/google`, sign in, and enter the client ID and the new secret. Never paste a secret into a chat.
6. Tap **Connect YouTube** and choose the account that owns the channel. Then tap **Connect Gmail**. Leave every box ticked. Google warns that the app is not verified. It is your own app: Advanced, then continue.

YouTube and Gmail are two separate connections, because a channel can belong to a brand account.

## Replace an exposed secret

Google lets a client have two secrets, so nothing has to stop. ([Google's steps](https://support.google.com/cloud/answer/15549257))

1. Add a new secret and save it in the workspace, as above. Connections stay.
2. If something else uses the same client, for example a connector in Claude, enter the new secret there too.
3. Check that YouTube and Gmail still answer. Then tap **Disable** on the old secret in Google Cloud. The exposed secret is harmless from then on.
4. After a day without problems, delete the old secret.
5. If a refresh token was exposed too, remove the app at [myaccount.google.com/connections](https://myaccount.google.com/connections) and connect again. That ends every old token.

## Access that ends after seven days

While the app's publishing status is **Testing**, Google ends each consent after seven days. The workspace shows the date if this applies. To stop it:

1. In [Branding](https://console.cloud.google.com/auth/branding), fill in the home page `https://uaiw.pawansatoshi.workers.dev/about`, the privacy page `https://uaiw.pawansatoshi.workers.dev/privacy`, and the authorized domain `pawansatoshi.workers.dev`.
2. In [Audience](https://console.cloud.google.com/auth/audience), tap **Publish app**.
3. Reconnect YouTube and Gmail once.

Verification by Google is not needed for fewer than 100 users, but the "not verified" warning stays. ([source](https://support.google.com/cloud/answer/13464323)) In October 2026 several people reported that the Publish button stayed off for private apps. Missing Branding fields were the reason Google named. This has not been tried here yet.

## Tools

| Tool | What it does | Permission for the app |
| --- | --- | --- |
| `connection_status` | What is connected, with a real test on request | any |
| `youtube_overview` | Subscribers, totals, views of the latest uploads | YouTube |
| `youtube_audience` | Countries, age, gender, devices | YouTube |
| `youtube_videos` | Best videos of a period | YouTube |
| `youtube_report` | Any other channel report | YouTube |
| `youtube_media_kit` | Media kit as data and Markdown | YouTube |
| `gmail_search`, `gmail_read` | Find and read conversations | Gmail, read |
| `gmail_draft` | Write a draft or an answer. Never sends. | Gmail, drafts |
| `gmail_send` | Ask to send a draft | Gmail, drafts, and your approval of the exact text |

The media kit is also a page to print or save as PDF: `/connect/youtube/media-kit`. Approvals are at `/connect/approvals`.

## Adding another service

A service is one file with its scopes, a check and its tools, like `gateway/src/providers/youtube.ts`. List it in its provider (`google.ts`), describe its tools in `shared/registry.js`, and add its host to `gateway/src/policy.ts`. A provider other than Google is one more object of the type `Provider`. Sign-in, encryption, renewal, permissions, approvals and the log are shared.
