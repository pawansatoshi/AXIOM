import appJs from "../../ui/app.txt";
import { CSS } from "./html";

const SHELL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b6e4f"><title>AI Workspace</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/app.css"></head><body><main id="app"><p class="soft">Loading…</p></main><script src="/app.js"></script></body></html>`;
const TYPES: Record<string, [string, string]> = { "/app.js": [appJs, "text/javascript"], "/app.css": [CSS, "text/css"] };

export function asset(path: string, req: Request, head = ""): Response | null {
  const a = TYPES[path];
  if (a) return new Response(req.method === "HEAD" ? null : a[0], { headers: { "content-type": `${a[1]}; charset=utf-8`, "cache-control": "no-cache" } });
  if (!["/", "/login", "/setup"].includes(path)) return null;
  return new Response(req.method === "HEAD" ? null : SHELL.replace("</title>", () => `</title>${head}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
