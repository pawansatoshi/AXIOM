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

## Make the access permanent

While the app's publishing status is **Testing**, Google ends each consent after seven days. No program can prevent that. Publishing the app does. The setup page shows these steps too, under **Make the access permanent**.

1. In [Branding](https://console.cloud.google.com/auth/branding), fill in the app name, support email and contact email. Add the authorized domain `pawansatoshi.workers.dev` first, then:
   - Home page `https://uaiw.pawansatoshi.workers.dev/about`
   - Privacy policy `https://uaiw.pawansatoshi.workers.dev/privacy`
   - Terms of service `https://uaiw.pawansatoshi.workers.dev/terms`
2. In [Audience](https://console.cloud.google.com/auth/audience), tap **Publish app**. The status must say **In production**.
3. Reconnect YouTube and Gmail once at `https://uaiw.pawansatoshi.workers.dev/connect/google`. The page must then say **This access has no end date**.

This address can also be verified in [Search Console](https://search.google.com/search-console/welcome): choose URL prefix, then HTML tag, and paste the tag on the setup page. That does not help with app verification, see below.

Connections made before publishing keep their old end date. This was checked here with a real renewal, so step 3 is needed. If the page still names an end date after a reconnect, wait a few hours and reconnect again: one person on Google's forum reported such a delay.

## Google's Verification Center

It says that branding and data access are not verified. That is correct and needs no action. Google does not require verification when [you are the only user, or a few people you know](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) use the app. The "not verified" warning at sign-in and a limit of 100 new users stay. Access tokens and renewal are not affected.

| Permission | Google's class |
| --- | --- |
| `youtube.readonly`, `yt-analytics.readonly` | sensitive |
| `gmail.readonly`, `gmail.compose` | [restricted](https://developers.google.com/workspace/gmail/api/auth/scopes) |

Full verification is not possible at this free address:

- Google wants [every authorized domain](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification) verified by the project's owner, [with a DNS record](https://support.google.com/cloud/answer/13804266). Nobody but Cloudflare can add DNS records under `workers.dev`, and nobody but Anthropic can for `claude.ai`.
- Restricted Gmail permissions also need a yearly assessment, [priced by an outside assessor](https://support.google.com/cloud/answer/13463817).

It would take an own domain, a separate project for any client that returns to `claude.ai`, a demonstration video and that assessment. Consider it only if other people will use the app.

Do not remove `claude.ai` from the authorized domains while an OAuth client in the project has a `claude.ai` return address. Do not upload a logo: it triggers verification.

## Renewal, checks and recovery

- Access tokens last about an hour. The gateway renews them when needed, and once more if Google refuses one. Refresh tokens are stored encrypted (AES-256-GCM).
- Every six hours the gateway renews each connection and makes one small real request. This also keeps Google from counting a token as unused, which happens after six months.
- After a temporary failure the token is kept and tried again after half an hour. After three failures, when Google ends a consent, or three days before a known end date, the dashboard shows it, and Telegram too if you connected it.
- "Live checks" tests a real renewal. Once its workflow is on the default branch it runs daily, and GitHub mails you if it fails.
- Google still ends access if you remove the app, or change your Google password (for Gmail). Then one tap on Reconnect is needed.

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
