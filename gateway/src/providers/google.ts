import type { Provider } from "./types";
import { gmail } from "./gmail";
import { youtube } from "./youtube";

/** Google, with the owner's own OAuth client. To add a Google service, write a Service file and list it here. */
export const google: Provider = {
  id: "google", label: "Google",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", revokeUrl: "https://oauth2.googleapis.com/revoke",
  // Without offline access and a fresh consent Google leaves out the refresh token.
  authorizeParams: { access_type: "offline", prompt: "consent select_account" },
  clientId: /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/, clientSecret: /^[\w-]{20,100}$/,
  explain(status, body) {
    const e = body?.error, reason = e?.errors?.[0]?.reason ?? e?.details?.find((d: any) => d.reason)?.reason ?? "", text = String(e?.message ?? "").slice(0, 400);
    if (/accessNotConfigured|SERVICE_DISABLED/.test(reason)) return { status: 424, code: "api_not_enabled", message: `This Google API is off in your Cloud project. Turn it on, wait a minute and try again. Google says: ${text}` };
    if (/quota|rateLimit|RATE_LIMIT/i.test(reason) || status === 429) return { status: 429, code: "quota_exhausted", message: "Google's free quota for this API is used up for now. Try again later. Nothing was charged." };
    if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/.test(reason)) return { status: 424, code: "not_connected", message: "Google did not grant a needed permission. Reconnect and leave every box ticked." };
    if (status === 404) return { status: 404, code: "not_found", message: "Google has no such item" };
    if (status === 400) return { status: 400, code: "invalid_arguments", message: `Google refused the request: ${text}` };
    return null;
  },
  services: [youtube, gmail],
};
