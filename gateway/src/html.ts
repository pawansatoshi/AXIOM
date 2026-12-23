export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const CSS = `:root{color-scheme:light dark;--bg:#f6f7f5;--card:#fff;--ink:#16211b;--soft:#5a6a61;--line:#dbe1dc;--go:#0b6e4f;--goink:#fff;--bad:#b3261e;--warn:#8a5a00}
@media(prefers-color-scheme:dark){:root{--bg:#0f1512;--card:#18211c;--ink:#e7eee9;--soft:#9db0a5;--line:#2b3831;--go:#4cc79a;--goink:#06251a;--bad:#ff8a80;--warn:#f0c060}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Noto Sans Devanagari",sans-serif}
main{max-width:34rem;margin:0 auto;padding:1.25rem 1rem 6rem}h1{font-size:1.35rem;line-height:1.25;margin:.5rem 0 1rem}
a{color:var(--go)}input[type=text],input[type=password],textarea,select{width:100%;padding:.75rem;border:1px solid var(--line);border-radius:.6rem;background:var(--card);color:inherit;font:inherit}
button,.button{min-height:48px;padding:.65rem 1.1rem;border:0;border-radius:.6rem;background:var(--go);color:var(--goink);font:inherit;font-weight:600;text-decoration:none;display:inline-block;cursor:pointer}
button.quiet{background:none;color:var(--ink);border:1px solid var(--line)}button[disabled]{opacity:.55}:focus-visible{outline:3px solid var(--go);outline-offset:2px}
.row{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1rem}.pick{display:flex;gap:.7rem;padding:.8rem;border:1px solid var(--line);border-radius:.6rem;margin:.5rem 0;background:var(--card)}.pick input{width:1.25rem;height:1.25rem;flex:none}
ol.steps{padding-left:1.3rem}ol.steps li{margin:0 0 1rem;padding-left:.3rem}ol.steps li>span{display:block;margin-top:.5rem}.err{color:var(--bad);overflow-wrap:anywhere}.soft{color:var(--soft)}h2{font-size:1.05rem;margin:0 0 .6rem}h1{overflow-wrap:anywhere}
.card{background:var(--card);border:1px solid var(--line);border-radius:.8rem;padding:1rem;margin:1rem 0}.card>:last-child{margin-bottom:0}.card p{margin:.4rem 0}
.fact{display:flex;justify-content:space-between;gap:1rem;padding:.3rem 0}.fact b{text-align:right;overflow-wrap:anywhere}.state{padding:.8rem 1rem;border-radius:.8rem;border:1px solid var(--line);font-weight:600;color:var(--go)}.state.warn{color:var(--warn)}
.list{list-style:none;margin:1rem 0;padding:0}.list li{border-bottom:1px solid var(--line)}.list a{display:grid;grid-template-columns:1fr auto;gap:0 .8rem;padding:.8rem 0;color:inherit;text-decoration:none}.list a b,.item b{overflow-wrap:anywhere}.list a .soft{grid-column:1;font-size:.9rem}.list a .badge{grid-column:2;grid-row:1/span 2;align-self:center}
.item{display:flex;justify-content:space-between;gap:1rem;align-items:center;padding:.6rem 0}.item p{margin:0;font-size:.9rem}
.badge{font-size:.85rem;font-weight:600;color:var(--soft)}.badge.done,.badge.running{color:var(--go)}.badge.failed{color:var(--bad)}.badge.waiting_approval,.badge.paused{color:var(--warn)}
.field{display:block;margin:.7rem 0}.field>span{display:block;margin-bottom:.25rem;font-weight:600}.text{white-space:pre-wrap;overflow-wrap:anywhere}textarea{margin-bottom:.6rem}details{margin:.8rem 0}summary{min-height:44px;display:flex;align-items:center;cursor:pointer;color:var(--go);font-weight:600}
button.danger{background:none;color:var(--bad);border:1px solid var(--bad)}.wide{display:block;text-align:center;margin:1rem 0}progress{width:100%;height:.5rem;accent-color:var(--go)}.code{background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:.8rem;font:13px/1.5 ui-monospace,monospace;overflow:auto;max-height:70vh}
.log{padding-left:1.6rem}.log p{margin:.1rem 0 .8rem}.busy{opacity:.6}
nav{position:fixed;inset:auto 0 0 0;display:flex;background:var(--card);border-top:1px solid var(--line);padding-bottom:env(safe-area-inset-bottom)}.pick .soft{display:block;font-size:.9rem}input[type=search]{width:100%;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:.75rem 1rem;margin:0 0 .6rem;min-height:3rem;-webkit-appearance:none;appearance:none}li.choose{display:flex;align-items:center;gap:12px}li.choose a{flex:1;min-width:0}li.choose input{flex:none;width:24px;height:24px}nav a{flex:1 1 auto;min-width:0;text-align:center;padding:.95rem .1rem;font-size:.78rem;color:var(--soft);text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}nav a[aria-current]{color:var(--go);font-weight:700;box-shadow:inset 0 3px var(--go)}
pre{white-space:pre-wrap;overflow-wrap:anywhere}`;

/** A small server-rendered page. Scripts are allowed only by hash or from this origin. */
export function page(title: string, body: string, status = 200, formTarget = "", script = "", head = ""): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}<style>${CSS}</style></head><body><main><h1>${esc(title)}</h1>${body}</main>${script ? `<script src="${script}"></script>` : ""}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self' ${formTarget}; frame-ancestors 'none'; base-uri 'none'` } });
}
