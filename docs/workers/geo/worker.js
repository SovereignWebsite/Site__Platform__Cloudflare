// geo: a no-logs place service for our websites' observability (first: PrompTugal.news).
// A browser's GET on the root returns {"country_code","country","city"} from request.cf, the data Cloudflare already
// attaches to each request. The Worker never reads the IP, user agent, referrer, path beyond "is it /", or query,
// and never logs, stores, counts or echoes anything. The only header it reads is Origin, to decide CORS, and the
// value it sends back is the entry from its own allowlist, never the header's text.
// Basis: Dinis Cruz, 12 Dec 2026, brief verbatim in Site__Agent__Cloudflare
// site/factory/dinis-cruz/cl-8/starts/2026-12-12__geo-brief.md. Draft by cl-8.cloudflare.geo@dinis; not deployed.

const MAX_CITY = 60;
const BASE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', vary: 'Origin' };

let names = null;
function countryName(code) {
  try { names ??= new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }); return names.of(code) || ''; } catch { return ''; }
}

// Plain text, at most 60 characters: no control or format characters, spaces collapsed.
export function plain(s, max = MAX_CITY) {
  if (typeof s !== 'string') return '';
  const t = s.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, max).join('').trim();
}

// Only these three fields; never region, latitude, longitude, postal code, the IP or anything from headers.
// City is the most identifying field: it is returned only when INCLUDE_CITY is exactly "1" (cl-8.security, 12 Dec 2026);
// any other value, or none, means city is "".
export function place(cf, env = {}) {
  const raw = typeof cf?.country === 'string' ? cf.country : '';
  const code = /^[A-Z]{2}$/.test(raw) && raw !== 'XX' ? raw : '';
  const city = code && env.INCLUDE_CITY === '1' ? plain(cf?.city) : '';
  return { country_code: code, country: code ? countryName(code) : '', city };
}

export function allowedOrigins(env) {
  try { const list = JSON.parse(env.ALLOWED_ORIGINS || '[]'); return Array.isArray(list) ? list.filter((o) => typeof o === 'string' && o !== '*' && /^https:\/\/[a-z0-9.-]+$/.test(o)) : []; } catch { return []; }
}

const reply = (status, body, extra = {}) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { ...BASE, ...(body === null ? {} : { 'content-type': 'application/json; charset=utf-8' }), ...extra },
});

export default {
  async fetch(request, env) {
    try {
      if (new URL(request.url).pathname !== '/') return reply(404, { error: 'not found' });
      const method = request.method;
      if (method !== 'GET' && method !== 'OPTIONS') return reply(405, { error: 'method not allowed' }, { allow: 'GET, OPTIONS' });
      const origin = request.headers.get('origin');
      const match = allowedOrigins(env).find((o) => o === origin);
      if (!match) return reply(403, { error: 'origin not allowed' });
      const cors = { 'access-control-allow-origin': match };
      if (method === 'OPTIONS') return reply(204, null, { ...cors, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-max-age': '600' });
      return reply(200, place(request.cf, env), cors);
    } catch {
      return reply(500, { error: 'unavailable' });
    }
  },
};
