// Local tests for the broker: throwaway keys made here, a fake api.cloudflare.com and fake Access certs. Run: node test.mjs
// No Cloudflare account is called. The last check greps every answer and log line for the token and token-shaped strings.
import { handle } from './core/logic.js';
import agentDoor, { authorise, NAMESPACE } from './agent-door/worker.js';
import peopleDoor from './people-door/worker.js';
import { _resetCache } from './lib/jwt.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { tmpdir } from 'node:os';

let fail = 0;
const check = (name, ok, detail = '') => { fail += !ok; console.log(ok ? 'pass' : 'FAIL', name, ok ? '' : detail); };
const TOKEN = 'TESTTOKEN_' + 'x'.repeat(30);   // stands in for the read token; must never appear in an answer or a log
const ZID = 'a'.repeat(32), ZID2 = 'b'.repeat(32), ACC = 'c'.repeat(32);
const logs = [], answers = [];

// ---------- core ----------
const cfCalls = [];
const fakeCf = async (u, init) => {
  cfCalls.push(u);
  if (init?.headers?.authorization !== `Bearer ${TOKEN}`) return new Response('{}', { status: 401 });
  const p = new URL(u).pathname;
  const ok = (result, info) => new Response(JSON.stringify({ success: true, errors: [], result, result_info: info }), { headers: { 'cf-ray': 'ray1' } });
  if (p === '/client/v4/zones') return ok([{ id: ZID, name: 'example.org', status: 'active', paused: false }, { id: ZID2, name: 'example.net', status: 'pending', paused: false }], { total_pages: 1 });
  if (p === `/client/v4/zones/${ZID}`) return ok({ id: ZID, name: 'example.org', status: 'active', paused: false, type: 'full', name_servers: ['a.ns', 'b.ns'] });
  if (p === `/client/v4/zones/${ZID}/dns_records`) return ok([{ id: 'r1', type: 'A', name: 'example.org', content: '192.0.2.1', ttl: 300, proxied: true, comment: 'drop me' }], { total_pages: 1 });
  if (p === `/client/v4/accounts/${ACC}/workers/scripts`) return ok([{ id: 'cl8-fetch', modified_on: '2026-12-12T00:00:00Z', etag: 'drop' }]);
  if (p === `/client/v4/zones/${ZID2}`) return new Response(JSON.stringify({ success: false, errors: [{ code: 1003, message: `token ${TOKEN} echoed` }] }), { status: 403 });
  return new Response('{}', { status: 404 });
};
const kv = new Map();
const env = { BROKER_MODE: 'read', CF_API_TOKEN: TOKEN, ACCOUNT_ID: ACC, HANDLE_KEY: 'handle-key-for-tests', USAGE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } } };
const deps = { fetch: fakeCf, log: (o) => logs.push(JSON.stringify(o)) };
const files = {
  agents: { agents: { 'ag': { scopes: ['cf:read'], cap_day: 50 }, 'noscope': { scopes: [], cap_day: 5 }, 'capped': { scopes: ['cf:read'], cap_day: 2 } } },
  people: { people: { owner: { scopes: ['cf:read'], cap_day: 50 } } },
};
const core = async (c, e = env) => { const r = await handle(c, e, deps, files); answers.push(JSON.stringify(r)); return r; };

let r = await core({ door: 'people', caller: 'owner', action: 'zones.list' });
check('people: zones.list shows ids', r.status === 200 && r.body.result.zones[0].zone === ZID && r.body.untrusted === true, JSON.stringify(r));
r = await core({ door: 'agent', caller: 'ag', action: 'zones.list' });
const h = r.body.result?.zones?.[0]?.zone;
check('agent: zones.list masks ids as handles', r.status === 200 && /^[0-9a-f]{24}$/.test(h) && !JSON.stringify(r).includes(ZID), JSON.stringify(r));
r = await core({ door: 'agent', caller: 'ag', action: 'zone.get', params: { zone: h } });
check('agent: zone.get by handle', r.status === 200 && r.body.result.name === 'example.org' && r.body.result.zone === h && !JSON.stringify(r).includes(ZID), JSON.stringify(r));
r = await core({ door: 'agent', caller: 'ag', action: 'zone.get', params: { zone: ZID } });
check('agent: a raw zone id is refused', r.status === 400, JSON.stringify(r));
r = await core({ door: 'agent', caller: 'ag', action: 'dns.list', params: { zone: h, type: 'A' } });
check('agent: dns.list trimmed', r.status === 200 && r.body.result.records.length === 1 && !('comment' in r.body.result.records[0]) && !('id' in r.body.result.records[0]), JSON.stringify(r));
r = await core({ door: 'people', caller: 'owner', action: 'dns.list', params: { zone: ZID, type: 'SOA' } });
check('dns.list: record type outside the list refused', r.status === 400, JSON.stringify(r));
r = await core({ door: 'people', caller: 'owner', action: 'workers.list' });
check('workers.list trimmed', r.status === 200 && r.body.result.workers[0].name === 'cl8-fetch' && !JSON.stringify(r).includes('etag'), JSON.stringify(r));
r = await core({ door: 'people', caller: 'owner', action: 'dns.edit', params: {} });
check('unknown action refused', r.status === 400);
r = await core({ door: 'people', caller: 'owner', action: '__proto__' });
check('prototype key as action refused', r.status === 400);
r = await core({ door: 'people', caller: 'owner', action: 'zones.list', params: { page: 1, path: '/accounts' } });
check('unexpected parameter refused', r.status === 400);
r = await core({ door: 'people', caller: 'owner', action: 'zones.list', params: { page: 999 } });
check('page out of range refused', r.status === 400);
r = await core({ door: 'people', caller: 'ag', action: 'zones.list' });
check('agent name at the people door refused', r.status === 403);
r = await core({ door: 'agent', caller: 'owner', action: 'zones.list' });
check('person handle at the agent door refused', r.status === 403);
r = await core({ door: 'other', caller: 'owner', action: 'zones.list' });
check('unknown door refused', r.status === 400);
r = await core({ door: 'agent', caller: 'noscope', action: 'zones.list' });
check('caller without the scope refused', r.status === 403);
await core({ door: 'agent', caller: 'capped', action: 'zones.list' }); await core({ door: 'agent', caller: 'capped', action: 'zones.list' });
r = await core({ door: 'agent', caller: 'capped', action: 'zones.list' });
check('daily cap per caller', r.status === 429);
check('one KV write per allowed call', [...kv.keys()].every((k) => /^cap:\d{4}-\d\d-\d\d:(agent|people):/.test(k)) && kv.get([...kv.keys()].find((k) => k.endsWith(':capped'))) === '2');
r = await core({ door: 'people', caller: 'owner', action: 'zones.list' }, { ...env, BROKER_MODE: 'off' });
check('kill switch: BROKER_MODE off refuses', r.status === 503);
r = await core({ door: 'people', caller: 'owner', action: 'zones.list' }, { ...env, BROKER_MODE: 'write' });
check('no write mode exists', r.status === 503);
r = await core({ door: 'people', caller: 'owner', action: 'zones.list' }, { ...env, CF_API_TOKEN: '' });
check('no token: fails closed', r.status === 503);
r = await core({ door: 'people', caller: 'owner', action: 'zone.get', params: { zone: ZID2 } });
check('upstream error: status and codes only', r.status === 502 && r.body.codes[0] === 1003 && !JSON.stringify(r).includes('echoed'), JSON.stringify(r));
check('every API call went to api.cloudflare.com/client/v4', cfCalls.every((u) => u.startsWith('https://api.cloudflare.com/client/v4/')));
check('one log line per call, with params hash', logs.length === answers.length && logs.every((l) => /"params_sha256":"[0-9a-f]{64}"/.test(l)));

// ---------- agent door ----------
const d = mkdtempSync(tmpdir() + '/broker-');
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', `${d}/k`]);
execFileSync('ssh-keygen', ['-q', '-t', 'ecdsa', '-b', '256', '-N', '', '-f', `${d}/ec`]);
const agents = { a: { ssh: readFileSync(`${d}/k.pub`, 'utf8').trim() }, c: { ssh: readFileSync(`${d}/ec.pub`, 'utf8').trim() } };
function sign(text, key, ns = NAMESPACE) {
  rmSync(`${d}/m.sig`, { force: true }); writeFileSync(`${d}/m`, text);
  execFileSync('ssh-keygen', ['-Y', 'sign', '-q', '-f', key, '-n', ns, `${d}/m`]);
  return Buffer.from(readFileSync(`${d}/m.sig`)).toString('base64');
}
function req(agent, body, { ts = Math.floor(Date.now() / 1000), key = `${d}/k`, ns, signBody, path = '/act', host = 'door.test' } = {}) {
  const sig = sign(`POST\n${host}\n${path}\n${ts}\n${createHash('sha256').update(signBody ?? body).digest('hex')}`, key, ns);
  return new Request(`https://door.test/act`, { method: 'POST', body, headers: { 'x-agent': agent, 'x-timestamp': String(ts), 'x-signature': sig } });
}
const B = JSON.stringify({ action: 'zones.list' });
const au = async (rq) => { const bytes = new Uint8Array(await rq.clone().arrayBuffer()); return authorise(rq, bytes, agents); };
check('agent door: Ed25519 signature', (await au(req('a', B))).ok);
check('agent door: ECDSA P-256 signature', (await au(req('c', B, { key: `${d}/ec` }))).ok);
check('agent door: wrong key refused', !(await au(req('c', B))).ok);
check('agent door: unknown agent refused', !(await au(req('z', B))).ok);
check('agent door: tampered body refused', !(await au(req('a', B, { signBody: '{}' }))).ok);
check('agent door: old timestamp refused', !(await au(req('a', B, { ts: Math.floor(Date.now() / 1000) - 120 }))).ok);
check('agent door: cl8-fetch namespace refused', !(await au(req('a', B, { ns: 'cl8-cloudflare-worker' }))).ok);
check('agent door: signature for another path refused', !(await au(req('a', B, { path: '/fetch' }))).ok);
check('agent door: signature for another host refused', !(await au(req('a', B, { host: 'other.test' }))).ok);
const unsigned = await agentDoor.fetch(new Request('https://door.test/act', { method: 'POST', body: B }), { CORE: { call: async () => { throw new Error('must not be reached'); } } });
check('agent door: unsigned request never reaches the core', unsigned.status === 401);
const enrolledOnly = await agentDoor.fetch(req('a', B), { CORE: { call: async () => { throw new Error('must not be reached'); } } });
check('agent door: only agents.json keys count (test key not enrolled)', enrolledOnly.status === 401);

// ---------- people door ----------
const TEAM = 'https://team.cloudflareaccess.com', AUD = 'aud-tag-test';
const kp = await webcrypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await webcrypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
let certFetches = 0;
const certs = async (u) => { certFetches++; return u === `${TEAM}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : new Response('{}', { status: 404 }); };
const b64u = (b) => Buffer.from(b).toString('base64url');
async function jwt(claims, { alg = 'RS256', kid = 'k1' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg, kid })), body = b64u(JSON.stringify({ iss: TEAM, aud: [AUD], exp: now + 600, nbf: now - 5, email: 'owner@example.test', ...claims }));
  const sig = alg === 'none' ? '' : b64u(await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, Buffer.from(`${head}.${body}`)));
  return `${head}.${body}.${sig}`;
}
const penv = { TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, PEOPLE: JSON.stringify({ 'Owner@Example.test': 'owner' }), CORE: { call: async (c) => ({ status: 200, body: { forwarded: c } }) } };
async function peopleWith(over, token) {
  const rq = new Request('https://web.test/act', { method: 'POST', body: B, headers: { 'cf-access-jwt-assertion': token, 'x-broker': '1', 'content-type': 'application/json' } });
  return (await peopleDoor.fetch(rq, { ...penv, ...over }, ctxFor('owner@example.test'), { fetch: certs })).status;
}
const ctxFor = (email) => ({ access: { getIdentity: async () => ({ email }) } });
async function people(token, { ctx = ctxFor('owner@example.test'), path = '/act', headers = { 'x-broker': '1', 'content-type': 'application/json' }, body = B } = {}) {
  const rq = new Request(`https://web.test${path}`, { method: path === '/act' ? 'POST' : 'GET', body: path === '/act' ? body : undefined, headers: { ...(token ? { 'cf-access-jwt-assertion': token } : {}), ...headers } });
  const res = await peopleDoor.fetch(rq, penv, ctx, { fetch: certs });
  return [res.status, res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()];
}
_resetCache();
let [s, j] = await people(await jwt({}));
check('people door: valid token forwards the handle, never the email', s === 200 && j.forwarded.caller === 'owner' && !JSON.stringify(j).includes('@'), JSON.stringify(j));
[s] = await people(await jwt({}), { path: '/' });
check('people door: page served', s === 200);
[s] = await people(null); check('people door: no token refused', s === 403);
[s] = await people(await jwt({}, { alg: 'none' })); check('people door: alg none refused', s === 403);
[s] = await people(await jwt({}, { alg: 'HS256' })); check('people door: HS256 refused', s === 403);
[s] = await people(await jwt({ aud: ['other'] })); check('people door: wrong aud refused', s === 403);
[s] = await people(await jwt({ iss: 'https://evil.cloudflareaccess.com' })); check('people door: wrong iss refused', s === 403);
[s] = await people(await jwt({ exp: Math.floor(Date.now() / 1000) - 600 })); check('people door: expired refused', s === 403);
[s] = await people(await jwt({ nbf: Math.floor(Date.now() / 1000) + 600 })); check('people door: not yet valid refused', s === 403);
const before = certFetches;
[s] = await people(await jwt({}, { kid: 'k9' })); check('people door: unknown kid refetches once, then refuses', s === 403 && certFetches === before + 1);
[s] = await people(await jwt({ email: 'stranger@example.test' }), { ctx: ctxFor('stranger@example.test') }); check('people door: email not on the allowlist refused', s === 403);
[s] = await people(await jwt({}), { ctx: {} }); check('people door: no ctx.access refused', s === 403);
[s] = await people(await jwt({}), { ctx: ctxFor('other@example.test') }); check('people door: ctx.access disagreeing refused', s === 403);
const forged = (await jwt({})).split('.'); forged[1] = b64u(JSON.stringify({ iss: TEAM, aud: [AUD], exp: 9e9, email: 'owner@example.test', admin: true }));
[s] = await people(forged.join('.')); check('people door: altered claims refused', s === 403);
[s] = await people(await jwt({}), { headers: { 'content-type': 'application/json' } }); check('people door: no x-broker header refused', s === 400);
[s] = await people(await jwt({}), { headers: { 'x-broker': '1', 'content-type': 'application/json', origin: 'https://evil.test' } }); check('people door: cross-origin refused', s === 403);

const good = await jwt({});
check('people door: email allowlist keys matched case-insensitively', (await peopleWith({}, good)) === 200);
for (const [name, over] of [['TEAM_DOMAIN unset', { TEAM_DOMAIN: undefined }], ['TEAM_DOMAIN empty', { TEAM_DOMAIN: '' }], ['ACCESS_AUD unset', { ACCESS_AUD: undefined }], ['ACCESS_AUD empty', { ACCESS_AUD: '' }], ['PEOPLE unset', { PEOPLE: undefined }], ['PEOPLE empty', { PEOPLE: '' }], ['PEOPLE empty object', { PEOPLE: '{}' }], ['PEOPLE not JSON', { PEOPLE: 'x' }]]) {
  check(`people door: fails closed with ${name}`, (await peopleWith(over, good)) === 403);
}
const noAud = await jwt({ aud: undefined });
check('people door: token without aud refused', (await peopleWith({}, noAud)) === 403);

// ---------- token-shape grep ----------
const all = [...logs, ...answers].join('\n');
check('token never in an answer or a log line', !all.includes(TOKEN) && !all.includes('Bearer'));
check('no token-shaped string (40 or more token characters) in answers or logs', !/[A-Za-z0-9_-]{40,}/.test(all.replace(/"params_sha256":"[0-9a-f]{64}"/g, '')), (all.match(/[A-Za-z0-9_-]{40,}/) || [''])[0]);

rmSync(d, { recursive: true, force: true });
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
