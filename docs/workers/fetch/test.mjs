// Local test of worker.js: a throwaway key made here, fake Wikipedia and fake Workers AI. Run: node test.mjs
import worker from './worker.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
const d = mkdtempSync(tmpdir() + '/cf-'); execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', `${d}/k`]);
const pub = readFileSync(`${d}/k.pub`, 'utf8').trim();
const kv = new Map();
const env = { AI_MODEL: 'test-model', USER_AGENT: 'test', LLM_CALLS_PER_AGENT_DAY: '2', LLM_CALLS_TOTAL_DAY: '3',
  USAGE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } }, AGENTS: JSON.stringify({ a: { ssh: pub, scopes: ['fetch:wikipedia', 'llm'] }, b: { ssh: pub, scopes: ['fetch:wikipedia'] } }),
  AI: { run: async (m, i) => ({ response: `answer from ${m} (${i.messages[1].content.length} chars)` }) } };
globalThis.fetch = async (u) => { const t = new URL(u).searchParams.get('titles'); return new Response(JSON.stringify({ query: { pages: [t === 'Nope' ? { missing: true } : { title: t, fullurl: 'https://en.wikipedia.org/wiki/' + t, lastrevid: 1, extract: 'Lisbon is the capital of Portugal.' }] } })); };
function sign(body, ts, { key = `${d}/k`, path = '/fetch' } = {}) {
  rmSync(`${d}/m.sig`, { force: true });
  writeFileSync(`${d}/m`, `POST\nw.test\n${path}\n${ts}\n${createHash('sha256').update(body).digest('hex')}`);
  execFileSync('ssh-keygen', ['-Y', 'sign', '-q', '-f', key, '-n', 'cl8-cloudflare-worker', `${d}/m`]);
  return Buffer.from(readFileSync(`${d}/m.sig`)).toString('base64');
}
async function call(agent, bodyObj, { ts = Math.floor(Date.now() / 1000), sigBody, key } = {}) {
  const body = JSON.stringify(bodyObj);
  const sig = sign(sigBody ?? body, ts, { key });
  const r = await worker.fetch(new Request('https://w.test/fetch', { method: 'POST', body, headers: { 'x-agent': agent, 'x-timestamp': String(ts), 'x-signature': sig } }), env);
  return [r.status, await r.json()];
}
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', `${d}/other`]);
execFileSync('ssh-keygen', ['-q', '-t', 'ecdsa', '-b', '256', '-N', '', '-f', `${d}/ec`]);
const agentsObj = JSON.parse(env.AGENTS); agentsObj.c = { ssh: readFileSync(`${d}/ec.pub`, 'utf8').trim(), scopes: ['fetch:wikipedia'] }; env.AGENTS = JSON.stringify(agentsObj);
const cases = [
  ['signed fetch', await call('a', { source: 'wikipedia', title: 'Lisbon' }), (s, j) => s === 200 && j.text.includes('Lisbon') && j.untrusted === true],
  ['signed fetch + llm', await call('a', { source: 'wikipedia', title: 'Lisbon', ask: 'Capital of?' }), (s, j) => s === 200 && j.llm.answer.startsWith('answer') && !j.text],
  ['missing page', await call('a', { source: 'wikipedia', title: 'Nope' }), (s, j) => s === 200 && j.found === false],
  ['no llm scope', await call('b', { source: 'wikipedia', title: 'Lisbon', ask: 'x' }), (s) => s === 403],
  ['unknown agent', await call('z', { source: 'wikipedia', title: 'Lisbon' }), (s) => s === 401],
  ['wrong key', await call('a', { source: 'wikipedia', title: 'Lisbon' }, { key: `${d}/other` }), (s) => s === 401],
  ['tampered body', await call('a', { source: 'wikipedia', title: 'Lisbon' }, { sigBody: '{}' }), (s) => s === 401],
  ['old timestamp', await call('a', { source: 'wikipedia', title: 'Lisbon' }, { ts: Math.floor(Date.now() / 1000) - 120 }), (s) => s === 401],
  ['llm 2nd call (agent cap 2)', await call('a', { source: 'wikipedia', title: 'Lisbon', ask: 'y' }), (s) => s === 200],
  ['llm 3rd call refused (agent cap)', await call('a', { source: 'wikipedia', title: 'Lisbon', ask: 'z' }), (s, j) => s === 429 && /agent/.test(j.error)],
  ['ecdsa P-256 agent', await call('c', { source: 'wikipedia', title: 'Lisbon' }, { key: `${d}/ec` }), (s, j) => s === 200 && j.untrusted === true],
  ['ecdsa wrong key', await call('c', { source: 'wikipedia', title: 'Lisbon' }), (s) => s === 401],
  ['source from prototype', await call('a', { source: 'constructor', title: 'x' }), (s) => s === 400],
  ['null body', await call('a', null), (s) => s === 400],
  ['unknown source', await call('a', { source: 'http', title: 'x' }), (s) => s === 400],
];
let fail = 0;
for (const [name, [s, j], ok] of cases) { const p = ok(s, j); fail += !p; console.log(p ? 'pass' : 'FAIL', name, s, p ? '' : JSON.stringify(j)); }
const unsigned = await worker.fetch(new Request('https://w.test/fetch', { method: 'POST', body: '{"source":"wikipedia","title":"x"}' }), env);
console.log(unsigned.status === 401 ? 'pass' : 'FAIL', 'unsigned', unsigned.status); fail += unsigned.status !== 401;
process.exit(fail ? 1 : 0);
