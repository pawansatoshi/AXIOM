import appJs from "../../ui/app.txt";
import knowJs from "../../ui/know.txt";
import swJs from "../../ui/sw.txt";
import icon from "../../ui/icon.txt";
import manifest from "../../ui/manifest.txt";
import hash from "../../ui/hash.txt";
import portable from "../../ui/portable.txt";
import { shell } from "../../ui/shell.mjs";
import { CSS } from "./html";

const SHELL = shell(hash);
const TYPES: Record<string, [string, string]> = { "/app.js": [appJs, "text/javascript"], "/know.js": [knowJs, "text/javascript"], "/sw.js": [swJs, "text/javascript"], "/app.css": [CSS, "text/css"], "/icon.svg": [icon, "image/svg+xml"], "/axiom.mjs": [portable, "text/javascript"], "/manifest.webmanifest": [manifest, "application/manifest+json"] };

export function asset(path: string, req: Request, head = ""): Response | null {
  const a = TYPES[path];
  // A versioned address never changes its content, so the phone needs to load it once.
  if (a) return new Response(req.method === "HEAD" ? null : a[0], { headers: { "content-type": `${a[1]}; charset=utf-8`, "cache-control": new URL(req.url).searchParams.get("v") === hash ? "public, max-age=31536000, immutable" : "no-cache" } });
  if (!["/", "/login", "/setup"].includes(path)) return null;
  return new Response(req.method === "HEAD" ? null : SHELL.replace("</title>", () => `</title>${head}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
