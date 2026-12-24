import appJs from "../../ui/app.txt";
import knowJs from "../../ui/know.txt";
import swJs from "../../ui/sw.txt";
import icon from "../../ui/icon.txt";
import manifest from "../../ui/manifest.txt";
import hash from "../../ui/hash.txt";
import { CSS } from "./html";

const SHELL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="theme-color" content="#0b101b"><meta name="description" content="Your private AI workspace"><title>AXIOM</title><link rel="icon" href="/icon.svg"><link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/app.css?v=${hash}"></head><body><main id="app"><p class="soft">Loading…</p></main><script src="/app.js?v=${hash}"></script></body></html>`;
const TYPES: Record<string, [string, string]> = { "/app.js": [appJs, "text/javascript"], "/know.js": [knowJs, "text/javascript"], "/sw.js": [swJs, "text/javascript"], "/app.css": [CSS, "text/css"], "/icon.svg": [icon, "image/svg+xml"], "/manifest.webmanifest": [manifest, "application/manifest+json"] };

export function asset(path: string, req: Request, head = ""): Response | null {
  const a = TYPES[path];
  // A versioned address never changes its content, so the phone needs to load it once.
  if (a) return new Response(req.method === "HEAD" ? null : a[0], { headers: { "content-type": `${a[1]}; charset=utf-8`, "cache-control": new URL(req.url).searchParams.get("v") === hash ? "public, max-age=31536000, immutable" : "no-cache" } });
  if (!["/", "/login", "/setup"].includes(path)) return null;
  return new Response(req.method === "HEAD" ? null : SHELL.replace("</title>", () => `</title>${head}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
