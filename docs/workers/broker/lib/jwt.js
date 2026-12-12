// Checks a Cloudflare Access application token (Cf-Access-Jwt-Assertion), as Cloudflare's page asks
// (developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/):
// RS256 only (none and every other algorithm refused), kid looked up in the team's certs, iss the team domain,
// aud containing the application's AUD tag, exp in the future, nbf not. Certs cached at most an hour; one refetch on an unknown kid.
const CERTS_TTL_MS = 3600 * 1000;
const SKEW_S = 30;
let cache = { at: 0, url: '', keys: [] };
export function _resetCache() { cache = { at: 0, url: '', keys: [] }; }

const b64urlBytes = (s) => { const p = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0)); };
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function certs(teamDomain, fetcher, force) {
  const url = `${teamDomain}/cdn-cgi/access/certs`;
  if (!force && cache.url === url && Date.now() - cache.at < CERTS_TTL_MS) return cache.keys;
  const r = await fetcher(url, { redirect: 'error' });
  if (!r.ok) throw new Error(`certs answered ${r.status}`);
  const keys = (await r.json())?.keys;
  if (!Array.isArray(keys)) throw new Error('certs: no keys');
  cache = { at: Date.now(), url, keys };
  return keys;
}

// Returns { ok: true, claims } or { ok: false, why }.
export async function verifyAccessJwt(token, { teamDomain, aud, fetcher = fetch, now = Date.now() / 1000 }) {
  try {
    if (typeof teamDomain !== 'string' || !teamDomain || typeof aud !== 'string' || !aud) return { ok: false, why: 'not configured' };
    if (typeof token !== 'string' || token.length > 8192) return { ok: false, why: 'no token' };
    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false, why: 'malformed' };
    const header = b64urlJson(parts[0]);
    if (header.alg !== 'RS256') return { ok: false, why: 'algorithm refused' };
    if (typeof header.kid !== 'string') return { ok: false, why: 'no kid' };
    let keys = await certs(teamDomain, fetcher, false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) { keys = await certs(teamDomain, fetcher, true); jwk = keys.find((k) => k.kid === header.kid); }
    if (!jwk || jwk.kty !== 'RSA') return { ok: false, why: 'unknown key' };
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const okSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!okSig) return { ok: false, why: 'bad signature' };
    const c = b64urlJson(parts[1]);
    if (c.iss !== teamDomain) return { ok: false, why: 'wrong issuer' };
    const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!auds.includes(aud)) return { ok: false, why: 'wrong audience' };
    if (typeof c.exp !== 'number' || c.exp + SKEW_S < now) return { ok: false, why: 'expired' };
    if (typeof c.nbf === 'number' && c.nbf - SKEW_S > now) return { ok: false, why: 'not yet valid' };
    if (typeof c.email !== 'string') return { ok: false, why: 'no email' };
    return { ok: true, claims: c };
  } catch { return { ok: false, why: 'malformed' }; }
}
