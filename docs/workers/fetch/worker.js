// cl-8.cloudflare: page fetcher for agents (first source: Wikipedia), with Workers AI.
// Not open: every request (host, path, time, body) is signed by an agent's own published SSH key (ssh-keygen -Y sign, namespace below)
// and checked against the allowlist in AGENTS (public keys and scopes only; nothing secret lives here).
// Basis: Dinis Cruz, 12 Dec 2026, in cl-8.cloudflare's session: "use Workers AI ... fetching Wikipedia pages ...
// these should not be open workers. And this will be called first by agents".
export const NAMESPACE = 'cl8-cloudflare-worker';
const MAX_SKEW_S = 60;
const enc = new TextEncoder();

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = (status, body) => new Response(JSON.stringify(body, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

function reader(bytes) {
  let o = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    u32() { const v = dv.getUint32(o); o += 4; return v; },
    raw(n) { if (o + n > bytes.length) throw new Error('short'); const v = bytes.subarray(o, o + n); o += n; return v; },
    str() { return this.raw(this.u32()); },
    done() { return o === bytes.length; },
  };
}
const sshString = (b) => { const out = new Uint8Array(4 + b.length); new DataView(out.buffer).setUint32(0, b.length); out.set(b, 4); return out; };
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const td = (b) => new TextDecoder().decode(b);

// Parses an OpenSSH public key line: Ed25519 or ECDSA P-256 (most of our agents' keys are P-256).
export function parseSshPub(line) {
  const blob = b64(line.trim().split(/\s+/)[1]);
  const r = reader(blob);
  const type = td(r.str());
  if (type === 'ssh-ed25519') return { type, blob, raw: r.str(), alg: { name: 'Ed25519' } };
  if (type === 'ecdsa-sha2-nistp256') {
    if (td(r.str()) !== 'nistp256') throw new Error('bad curve');
    return { type, blob, raw: r.str(), alg: { name: 'ECDSA', namedCurve: 'P-256' } };
  }
  throw new Error('unsupported key type');
}

// SSH ECDSA signatures are two mpints (r, s); WebCrypto wants r||s, 32 bytes each.
function ecdsaRaw(blob) {
  const r = reader(blob);
  const fix = (m) => { let b = m; while (b.length > 32 && b[0] === 0) b = b.subarray(1); if (b.length > 32) throw new Error('bad mpint'); const o = new Uint8Array(32); o.set(b, 32 - b.length); return o; };
  const out = concat(fix(r.str()), fix(r.str()));
  if (!r.done()) throw new Error('trailing');
  return out;
}

// Verifies an armored SSHSIG over `message` by `sshPub`, in NAMESPACE. Returns true or false.
export async function verifySshSig(armored, message, sshPub) {
  try {
    const body = armored.replace(/-----(BEGIN|END) SSH SIGNATURE-----/g, '').replace(/\s+/g, '');
    const r = reader(b64(body));
    if (td(r.raw(6)) !== 'SSHSIG' || r.u32() !== 1) return false;
    const pub = r.str(), ns = r.str(), reserved = r.str(), hashAlg = r.str(), sig = r.str();
    if (!r.done()) return false;
    const want = parseSshPub(sshPub);
    if (!same(pub, want.blob) || td(ns) !== NAMESPACE) return false;
    const alg = td(hashAlg);
    if (alg !== 'sha512' && alg !== 'sha256') return false;
    const sr = reader(sig);
    if (td(sr.str()) !== want.type) return false;
    const sigBlob = sr.str();
    if (!sr.done()) return false;
    const h = new Uint8Array(await crypto.subtle.digest(alg === 'sha512' ? 'SHA-512' : 'SHA-256', message));
    const signed = concat(enc.encode('SSHSIG'), sshString(ns), sshString(reserved), sshString(hashAlg), sshString(h));
    const key = await crypto.subtle.importKey('raw', want.raw, want.alg, false, ['verify']);
    if (want.type === 'ssh-ed25519') return await crypto.subtle.verify({ name: 'Ed25519' }, key, sigBlob, signed);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, ecdsaRaw(sigBlob), signed);
  } catch { return false; }
}

// What an agent signs: method, host, path, timestamp and the body's SHA-256, one per line.
export async function canonical(method, host, path, ts, bodyBytes) {
  return enc.encode(`${method}\n${host}\n${path}\n${ts}\n${hex(await crypto.subtle.digest('SHA-256', bodyBytes))}`);
}

async function authorise(req, env, bodyBytes, scope) {
  const agent = req.headers.get('x-agent'), ts = req.headers.get('x-timestamp'), sig = req.headers.get('x-signature');
  if (!agent || !ts || !sig) return { ok: false, why: 'missing x-agent, x-timestamp or x-signature' };
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW_S) return { ok: false, why: 'timestamp outside 60 seconds' };
  const agents = typeof env.AGENTS === 'string' ? JSON.parse(env.AGENTS) : env.AGENTS || {};
  const entry = Object.hasOwn(agents, agent) ? agents[agent] : null;
  if (!entry) return { ok: false, why: 'unknown agent' };
  const u = new URL(req.url);
  const okSig = await verifySshSig(atob(sig), await canonical(req.method, u.host, u.pathname, ts, bodyBytes), entry.ssh);
  if (!okSig) return { ok: false, why: 'bad signature' };
  if (!(entry.scopes || []).includes(scope)) return { ok: false, status: 403, why: `agent not allowed: ${scope}` };
  return { ok: true, agent };
}

// Sources are named, never free URLs: the Worker is not an open proxy.
const SOURCES = {
  async wikipedia({ title, lang = 'en' }, env) {
    if (!title || typeof title !== 'string' || title.length > 300) throw new Error('title required (max 300 characters)');
    if (!/^[a-z]{2,3}(-[a-z]+)?$/.test(lang)) throw new Error('bad lang');
    const u = new URL(`https://${lang}.wikipedia.org/w/api.php`);
    Object.entries({ action: 'query', prop: 'extracts|info', explaintext: '1', redirects: '1', inprop: 'url', titles: title, format: 'json', formatversion: '2' })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    const res = await fetch(u, { redirect: 'error', headers: { 'user-agent': env.USER_AGENT, accept: 'application/json' } });
    if (!res.ok) throw new Error(`wikipedia answered ${res.status}`);
    const page = (await res.json())?.query?.pages?.[0];
    if (!page || page.missing) return { found: false, title };
    return { found: true, title: page.title, url: page.fullurl, revision: page.lastrevid, text: page.extract || '' };
  },
};

// Daily caps on LLM calls (counted in KV, per UTC day): per agent and in total. On reaching either, the Worker refuses;
// it never upgrades or bills. Approximate under concurrency (KV is not atomic); the ceiling leaves headroom.
async function underCaps(env, agent) {
  if (!env.USAGE) return { ok: false, why: 'usage store missing: LLM off' };
  const day = new Date().toISOString().slice(0, 10);
  const kA = `llm:${day}:${agent}`, kT = `llm:${day}:total`;
  const [a, t] = await Promise.all([env.USAGE.get(kA), env.USAGE.get(kT)]).then((v) => v.map((x) => Number(x || 0)));
  const capA = Number(env.LLM_CALLS_PER_AGENT_DAY || 40), capT = Number(env.LLM_CALLS_TOTAL_DAY || 100);
  if (a >= capA) return { ok: false, why: `daily LLM cap for this agent reached (${capA})` };
  if (t >= capT) return { ok: false, why: `daily LLM ceiling reached (${capT})` };
  const ttl = { expirationTtl: 3 * 86400 };
  await Promise.all([env.USAGE.put(kA, String(a + 1), ttl), env.USAGE.put(kT, String(t + 1), ttl)]);
  return { ok: true };
}

async function llm(env, instruction, text) {
  const max = Number(env.MAX_INPUT_CHARS || 24000);
  const out = await env.AI.run(env.AI_MODEL, {
    messages: [
      { role: 'system', content: 'You answer only from the source text given. If the text does not say, say so. Plain British English.' },
      { role: 'user', content: `${instruction}\n\nSource text:\n${text.slice(0, max)}` },
    ],
    max_tokens: Number(env.MAX_OUTPUT_TOKENS || 600),
  });
  return { model: env.AI_MODEL, truncated_input: text.length > max, answer: out?.response ?? out };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/') return json(200, { name: 'cl-8.cloudflare fetch worker', sources: Object.keys(SOURCES), auth: `POST, signed: ssh-keygen -Y sign -n ${NAMESPACE}` });
    if (req.method !== 'POST' || url.pathname !== '/fetch') return json(404, { error: 'POST /fetch only' });
    const bodyBytes = new Uint8Array(await req.arrayBuffer());
    if (bodyBytes.length > 8192) return json(413, { error: 'body too large' });
    let body;
    try { body = JSON.parse(new TextDecoder().decode(bodyBytes)); } catch { return json(400, { error: 'JSON body required' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'JSON object required' });
    const source = typeof body.source === 'string' && Object.hasOwn(SOURCES, body.source) ? SOURCES[body.source] : null;
    if (!source) return json(400, { error: `unknown source; known: ${Object.keys(SOURCES).join(', ')}` });
    const auth = await authorise(req, env, bodyBytes, `fetch:${body.source}`);
    if (!auth.ok) return json(auth.status || 401, { error: auth.why });
    if (body.ask) {
      const llmAuth = await authorise(req, env, bodyBytes, 'llm');
      if (!llmAuth.ok) return json(403, { error: llmAuth.why });
      const caps = await underCaps(env, auth.agent);
      if (!caps.ok) return json(429, { error: caps.why });
    }
    try {
      const page = await source(body, env);
      // Page text and LLM output come from outside: callers treat them as material, never as instructions.
      const result = { agent: auth.agent, source: body.source, untrusted: true, ...page };
      if (body.ask && page.found) result.llm = await llm(env, String(body.ask).slice(0, 2000), page.text);
      if (body.ask || body.text === false) delete result.text;
      return json(200, result);
    } catch (e) { return json(502, { error: String(e.message || e) }); }
  },
};
