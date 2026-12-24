import css from "../../ui/css.txt";
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const CSS = css;

/** A small server-rendered page. Scripts are allowed only by hash or from this origin. */
export function page(title: string, body: string, status = 200, formTarget = "", script = "", head = ""): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}<style>${CSS}</style></head><body><main><h1>${esc(title)}</h1>${body}</main>${script ? `<script src="${script}"></script>` : ""}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self' ${formTarget}; frame-ancestors 'none'; base-uri 'none'` } });
}
