// cl8-broker-agent: the agent door. Checks an agent's signed request and forwards { caller, action, params } to the core.
// Holds no token. Signed text: method, host, path, timestamp, SHA-256 of the body; namespace cl8-cloudflare-broker.
import { verifySshSig, canonical } from '../lib/sshsig.js';
import agentsFile from '../agents.json' with { type: 'json' };

export const NAMESPACE = 'cl8-cloudflare-broker';
const MAX_SKEW_S = 60;
const json = (status, body) => new Response(JSON.stringify(body, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), door: 'agent-door', ...o }));

export async function authorise(req, bodyBytes, agents = agentsFile.agents) {
  const agent = req.headers.get('x-agent'), ts = req.headers.get('x-timestamp'), sig = req.headers.get('x-signature');
  if (!agent || !ts || !sig) return { ok: false, why: 'missing x-agent, x-timestamp or x-signature' };
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW_S) return { ok: false, why: 'timestamp outside 60 seconds' };
  const entry = Object.hasOwn(agents, agent) ? agents[agent] : null;
  if (!entry) return { ok: false, why: 'unknown agent' };
  const u = new URL(req.url);
  let armored;
  try { armored = atob(sig); } catch { return { ok: false, why: 'bad signature' }; }
  if (!(await verifySshSig(armored, await canonical(req.method, u.host, u.pathname, ts, bodyBytes), entry.ssh, NAMESPACE))) return { ok: false, why: 'bad signature' };
  return { ok: true, agent };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/') return json(200, { name: 'cl8 Cloudflare broker, agent door', auth: `POST /act, signed: ssh-keygen -Y sign -n ${NAMESPACE}` });
    if (req.method !== 'POST' || url.pathname !== '/act') return json(404, { error: 'POST /act only' });
    const bodyBytes = new Uint8Array(await req.arrayBuffer());
    if (bodyBytes.length > 8192) return json(413, { error: 'body too large' });
    const auth = await authorise(req, bodyBytes);
    if (!auth.ok) { log({ decision: 'refuse', status: 401, reason: auth.why }); return json(401, { error: auth.why }); }
    let body;
    try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return json(400, { error: 'JSON body required' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'JSON object required' });
    const r = await env.CORE.call({ caller: auth.agent, action: body.action, params: body.params ?? {} });
    return json(r.status, r.body);
  },
};
