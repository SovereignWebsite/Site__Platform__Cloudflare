// The broker core's logic, apart from the Workers runtime so it can be tested in Node.
// Design: Site__Platform__Cloudflare docs/broker/README.md (draft 3, cl-8.security design pass a789a67).
// The core holds the read token (secret CF_API_TOKEN, set by Dinis) and runs only the named actions below.
// Each door reaches it through its own entrypoint, so the core knows which door forwarded a call; a door may only
// forward callers enrolled for it (agents.json for the agent door, access-policy.json for the people door).
import agentsFile from '../agents.json' with { type: 'json' };
import peopleFile from '../access-policy.json' with { type: 'json' };

const API = 'https://api.cloudflare.com/client/v4';
const ZONE_ID = /^[0-9a-f]{32}$/;
const HANDLE = /^[0-9a-f]{24}$/;
const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'CAA'];
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export function callers(door, files = { agents: agentsFile, people: peopleFile }) {
  return door === 'agent' ? files.agents.agents : door === 'people' ? files.people.people : null;
}

// Zone handles for agents: an HMAC of the zone id under HANDLE_KEY (a Worker secret), 24 hex characters.
async function handleOf(env, zoneId) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.HANDLE_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(zoneId))).slice(0, 24);
}

async function cf(env, deps, path) {
  const r = await deps.fetch(`${API}${path}`, { headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, accept: 'application/json' }, redirect: 'error' });
  const ray = r.headers.get('cf-ray') || '';
  let j = null;
  try { j = await r.json(); } catch { /* not JSON */ }
  if (!r.ok || !j || j.success !== true) {
    const codes = Array.isArray(j?.errors) ? j.errors.map((e) => Number(e.code)).filter(Number.isFinite) : [];
    const e = new Error(`cloudflare answered ${r.status}`); e.status = r.status; e.codes = codes; e.ray = ray; throw e;
  }
  return { result: j.result, info: j.result_info, ray };
}

// A zone parameter: an id from the people door, a handle from the agent door (mapped back by listing zones).
async function zoneId(env, deps, door, zone) {
  if (door === 'people') { if (!ZONE_ID.test(zone)) throw bad('zone: 32 hex characters'); return zone; }
  if (!HANDLE.test(zone)) throw bad('zone: a handle from zones.list');
  for (let page = 1; page <= 4; page++) {
    const { result, info } = await cf(env, deps, `/zones?per_page=50&page=${page}`);
    for (const z of result) if ((await handleOf(env, z.id)) === zone) return z.id;
    if (!info || page >= (info.total_pages || 1)) break;
  }
  throw bad('unknown zone handle');
}
const bad = (why) => Object.assign(new Error(why), { status: 400 });
const page = (p) => { if (p === undefined) return 1; if (!Number.isInteger(p) || p < 1 || p > 50) throw bad('page: 1 to 50'); return p; };
const zoneOut = async (env, door, z) => ({ zone: door === 'people' ? z.id : await handleOf(env, z.id), name: z.name, status: z.status, paused: z.paused });

// The named actions. Nothing else is reachable: there is no free path.
export const ACTIONS = {
  'zones.list': {
    scope: 'cf:read', params: ['page'],
    async run(env, deps, door, p) {
      const { result, info, ray } = await cf(env, deps, `/zones?per_page=50&page=${page(p.page)}`);
      return { ray, result: { zones: await Promise.all(result.map((z) => zoneOut(env, door, z))), total_pages: info?.total_pages ?? 1 } };
    },
  },
  'zone.get': {
    scope: 'cf:read', params: ['zone'],
    async run(env, deps, door, p) {
      const id = await zoneId(env, deps, door, p.zone);
      const { result: z, ray } = await cf(env, deps, `/zones/${id}`);
      return { ray, result: { ...(await zoneOut(env, door, z)), type: z.type, name_servers: z.name_servers } };
    },
  },
  'dns.list': {
    scope: 'cf:read', params: ['zone', 'type', 'page'],
    async run(env, deps, door, p) {
      if (p.type !== undefined && !RECORD_TYPES.includes(p.type)) throw bad(`type: one of ${RECORD_TYPES.join(', ')}`);
      const id = await zoneId(env, deps, door, p.zone);
      const q = new URLSearchParams({ per_page: '100', page: String(page(p.page)) });
      if (p.type) q.set('type', p.type);
      const { result, info, ray } = await cf(env, deps, `/zones/${id}/dns_records?${q}`);
      return { ray, result: { records: result.map((r) => ({ type: r.type, name: r.name, content: r.content, ttl: r.ttl, proxied: r.proxied })), total_pages: info?.total_pages ?? 1 } };
    },
  },
  'workers.list': {
    scope: 'cf:read', params: [],
    async run(env, deps) {
      const { result, ray } = await cf(env, deps, `/accounts/${env.ACCOUNT_ID}/workers/scripts`);
      return { ray, result: { workers: result.map((w) => ({ name: w.id, modified: w.modified_on })) } };
    },
  },
};

// Daily cap per caller: one KV write per allowed call (no total counter; the total is bounded by the sum of caps).
async function underCap(env, door, caller, cap) {
  if (!env.USAGE) return false;
  const k = `cap:${new Date().toISOString().slice(0, 10)}:${door}:${caller}`;
  const n = Number((await env.USAGE.get(k)) || 0);
  if (n >= cap) return false;
  await env.USAGE.put(k, String(n + 1), { expirationTtl: 3 * 86400 });
  return true;
}

// One call: { door, caller, action, params } -> { status, body }. Writes one log line (deps.log) per call.
export async function handle(call, env, deps = { fetch: (...a) => fetch(...a), log: (o) => console.log(JSON.stringify(o)) }, files) {
  const { door, caller, action } = call || {};
  const params = call?.params ?? {};
  const line = { t: new Date().toISOString(), door, caller: typeof caller === 'string' ? caller.slice(0, 80) : null, action: typeof action === 'string' ? action.slice(0, 40) : null, params_sha256: await sha256(JSON.stringify(params)) };
  const out = (status, body, extra = {}) => { deps.log({ ...line, decision: status === 200 ? 'allow' : 'refuse', status, ...extra }); return { status, body }; };
  if (env.BROKER_MODE !== 'read') return out(503, { error: 'broker is off' }, { reason: 'mode' });
  if (!env.CF_API_TOKEN || !env.HANDLE_KEY || !env.ACCOUNT_ID) return out(503, { error: 'broker not configured' }, { reason: 'config' });
  const enrolled = callers(door, files);
  if (!enrolled) return out(400, { error: 'unknown door' }, { reason: 'door' });
  const who = typeof caller === 'string' && Object.hasOwn(enrolled, caller) ? enrolled[caller] : null;
  if (!who) return out(403, { error: 'caller not enrolled at this door' }, { reason: 'caller' });
  const act = typeof action === 'string' && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!act) return out(400, { error: `unknown action; known: ${Object.keys(ACTIONS).join(', ')}` }, { reason: 'action' });
  if (!params || typeof params !== 'object' || Array.isArray(params)) return out(400, { error: 'params must be an object' }, { reason: 'params' });
  const extra = Object.keys(params).filter((k) => !act.params.includes(k));
  if (extra.length) return out(400, { error: `unexpected parameter: ${extra[0].slice(0, 40)}` }, { reason: 'params' });
  if (!(who.scopes || []).includes(act.scope)) return out(403, { error: `scope needed: ${act.scope}` }, { reason: 'scope' });
  if (!(await underCap(env, door, caller, Number(who.cap_day || 0)))) return out(429, { error: 'daily cap reached' }, { reason: 'cap' });
  try {
    const { result, ray } = await act.run(env, deps, door, params);
    return out(200, { action, untrusted: true, result }, { ray });
  } catch (e) {
    if (e.status === 400) return out(400, { error: e.message }, { reason: 'params' });
    return out(502, { error: e.status ? `cloudflare answered ${e.status}` : 'upstream error', codes: e.codes || [] }, { reason: 'upstream', cf_status: e.status || null, ray: e.ray || '' });
  }
}
