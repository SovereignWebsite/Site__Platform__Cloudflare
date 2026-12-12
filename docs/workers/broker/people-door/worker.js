// cl8-broker-web: the people door, behind Cloudflare Access with Google sign-in on its workers.dev address.
// It checks the Access token itself (lib/jwt.js) and ctx.access, and refuses if either is missing or they disagree.
// The email maps to a handle through the PEOPLE secret ({"<email>": "<handle>"}, entered by Dinis); only the handle
// goes further (to the core, and to the log). Holds no Cloudflare token.
import { verifyAccessJwt } from '../lib/jwt.js';

const SEC = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
const json = (status, body) => new Response(JSON.stringify(body, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC } });
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), door: 'people-door', ...o }));

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cloudflare broker</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:16px;max-width:60rem}pre{white-space:pre-wrap;background:#f4f4f4;padding:8px}button{margin:4px 4px 4px 0}</style></head>
<body><h1>Cloudflare broker</h1><p>Read only. Every call is logged.</p>
<p><button data-a="zones.list">Zones</button><button data-a="workers.list">Workers</button>
<label>Zone id <input id="zone" size="34" maxlength="32" autocomplete="off"></label><button data-a="zone.get">Zone</button><button data-a="dns.list">DNS records</button></p>
<pre id="out" aria-live="polite"></pre><script src="/app.js"></script></body></html>`;
const APP = `document.querySelectorAll('button[data-a]').forEach(b=>b.addEventListener('click',async()=>{const a=b.dataset.a;const z=document.getElementById('zone').value.trim();
const params=(a==='zone.get'||a==='dns.list')?{zone:z}:{};const out=document.getElementById('out');out.textContent='...';
const r=await fetch('/act',{method:'POST',headers:{'content-type':'application/json','x-broker':'1'},body:JSON.stringify({action:a,params})});
out.textContent=JSON.stringify(await r.json(),null,1);}));`;

export async function identify(req, env, ctx, deps = {}) {
  // Fail closed when the door is not configured: an unset ACCESS_AUD would let a token with no aud through.
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.TEAM_DOMAIN || '')) return { ok: false, why: 'door not configured' };
  if (typeof env.ACCESS_AUD !== 'string' || env.ACCESS_AUD.length < 8) return { ok: false, why: 'door not configured' };
  if (typeof env.PEOPLE !== 'string' || !env.PEOPLE.trim()) return { ok: false, why: 'door not configured' };
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) return { ok: false, why: 'no Access token' };
  const v = await verifyAccessJwt(token, { teamDomain: env.TEAM_DOMAIN, aud: env.ACCESS_AUD, fetcher: deps.fetch || fetch });
  if (!v.ok) return { ok: false, why: v.why };
  if (!ctx?.access) return { ok: false, why: 'Access did not authenticate this request' };
  let identity;
  try { identity = await ctx.access.getIdentity(); } catch { return { ok: false, why: 'no Access identity' }; }
  const email = String(v.claims.email).toLowerCase();
  if (!identity || String(identity.email || '').toLowerCase() !== email) return { ok: false, why: 'Access identity and token disagree' };
  let people;
  try { people = JSON.parse(env.PEOPLE); } catch { return { ok: false, why: 'door not configured' }; }
  if (!people || typeof people !== 'object' || Array.isArray(people) || !Object.keys(people).length) return { ok: false, why: 'door not configured' };
  people = Object.fromEntries(Object.entries(people).map(([k, v]) => [String(k).trim().toLowerCase(), v]));
  const handle = Object.hasOwn(people, email) ? people[email] : null;
  if (typeof handle !== 'string') return { ok: false, why: 'not on the allowlist' };
  return { ok: true, handle };
}

export default {
  async fetch(req, env, ctx, deps) {
    const url = new URL(req.url);
    const who = await identify(req, env, ctx, deps);
    if (!who.ok) { log({ decision: 'refuse', status: 403, reason: who.why }); return json(403, { error: who.why }); }
    if (req.method === 'GET' && url.pathname === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...SEC } });
    if (req.method === 'GET' && url.pathname === '/app.js') return new Response(APP, { headers: { 'content-type': 'text/javascript; charset=utf-8', ...SEC } });
    if (req.method !== 'POST' || url.pathname !== '/act') return json(404, { error: 'not found' });
    // Cross-site calls: a JSON body and a custom header (a form or a simple cross-site request cannot set it); same origin only.
    if (req.headers.get('x-broker') !== '1' || !(req.headers.get('content-type') || '').startsWith('application/json')) return json(400, { error: 'JSON with x-broker header required' });
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return json(403, { error: 'cross-origin refused' });
    const text = await req.text();
    if (text.length > 4096) return json(413, { error: 'body too large' });
    let body;
    try { body = JSON.parse(text); } catch { return json(400, { error: 'JSON body required' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'JSON object required' });
    const r = await env.CORE.call({ caller: who.handle, action: body.action, params: body.params ?? {} });
    return json(r.status, r.body);
  },
};
