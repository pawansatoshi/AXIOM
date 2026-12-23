// Temporary build relay. GitHub Actions uploads the tested gateway bundle here with its keyless OIDC identity.
// The deployer then reads it from D1, compares the SHA-256 with the one in the Actions log, and deploys it.
// It holds no secret and serves nothing. It is deleted once a repository secret allows direct deployment.
const un = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (s) => JSON.parse(new TextDecoder().decode(un(s)));
async function trusted(req) {
  const [h, p, s] = (req.headers.get('authorization') || '').slice(7).split('.');
  if (!s) return null;
  const head = json(h), c = json(p), t = Date.now() / 1000;
  if (head.alg !== 'RS256' || c.iss !== 'https://token.actions.githubusercontent.com' || c.aud !== 'uaiw-relay' || c.exp < t) return null;
  if (c.repository_id !== '1508348532' || c.repository_owner_id !== '141557022' || !['push', 'workflow_dispatch'].includes(c.event_name)) return null;
  const { keys } = await (await fetch('https://token.actions.githubusercontent.com/.well-known/jwks')).json();
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', keys.find((k) => k.kid === head.kid), alg, false, ['verify']);
  return (await crypto.subtle.verify(alg, key, un(s), new TextEncoder().encode(h + '.' + p))) ? c : null;
}
export default {
  async fetch(req, env) {
    if (req.method !== 'PUT') return new Response(null, { status: 404 });
    const who = await trusted(req).catch(() => null);
    if (!who) return new Response('denied', { status: 401 });
    const body = await req.text();
    if (body.length > 1500000) return new Response('too large', { status: 413 });
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT OR REPLACE INTO builds VALUES (?,?,?,?)').bind(who.sha, hash, body, Date.now()).run();
    return Response.json({ sha256: hash, commit: who.sha });
  },
};
