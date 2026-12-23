export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const CSS = `:root{color-scheme:light dark;--bg:#f6f7f5;--card:#fff;--ink:#16211b;--soft:#5a6a61;--line:#dbe1dc;--go:#0b6e4f;--goink:#fff;--bad:#b3261e;--warn:#8a5a00}
@media(prefers-color-scheme:dark){:root{--bg:#0f1512;--card:#18211c;--ink:#e7eee9;--soft:#9db0a5;--line:#2b3831;--go:#4cc79a;--goink:#06251a;--bad:#ff8a80;--warn:#f0c060}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Noto Sans Devanagari",sans-serif}
main{max-width:34rem;margin:0 auto;padding:1.25rem 1rem 4rem}h1{font-size:1.35rem;line-height:1.25;margin:.5rem 0 1rem}
a{color:var(--go)}input[type=text],input[type=password],textarea,select{width:100%;padding:.75rem;border:1px solid var(--line);border-radius:.6rem;background:var(--card);color:inherit;font:inherit}
button,.button{min-height:48px;padding:.65rem 1.1rem;border:0;border-radius:.6rem;background:var(--go);color:var(--goink);font:inherit;font-weight:600;text-decoration:none;display:inline-block;cursor:pointer}
button.quiet{background:none;color:var(--ink);border:1px solid var(--line)}button[disabled]{opacity:.55}:focus-visible{outline:3px solid var(--go);outline-offset:2px}
.row{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1rem}.pick{display:flex;gap:.7rem;padding:.8rem;border:1px solid var(--line);border-radius:.6rem;margin:.5rem 0;background:var(--card)}.pick input{width:1.25rem;height:1.25rem;flex:none}
ol.steps{padding-left:1.3rem}ol.steps li{margin:0 0 1rem;padding-left:.3rem}ol.steps li>span{display:block;margin-top:.5rem}.err{color:var(--bad)}.soft{color:var(--soft)}pre{white-space:pre-wrap;overflow-wrap:anywhere}`;

/** A small server-rendered page. Scripts are allowed only by hash or from this origin. */
export function page(title: string, body: string, status = 200, formTarget = "", script = ""): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main><h1>${esc(title)}</h1>${body}</main>${script ? `<script src="${script}"></script>` : ""}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self' ${formTarget}; frame-ancestors 'none'; base-uri 'none'` } });
}
