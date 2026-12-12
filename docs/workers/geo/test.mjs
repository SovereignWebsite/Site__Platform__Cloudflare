// Local tests of worker.js (no Cloudflare): node test.mjs
import worker, { place, plain } from './worker.js';
const env = { ALLOWED_ORIGINS: '["https://promptugal.news","https://www.promptugal.news"]', INCLUDE_CITY: '1' };
const CF = { country: 'PT', city: 'Lisbon', region: 'Lisbon', latitude: '38.7', longitude: '-9.1', postalCode: '1000', asn: 1, timezone: 'Europe/Lisbon' };
async function call(method = 'GET', { path = '/', origin = 'https://promptugal.news', cf = CF, headers = {}, e = env } = {}) {
  const h = { ...headers }; if (origin) h.origin = origin;
  const req = new Request('https://geo.test' + path, { method, headers: h });
  Object.defineProperty(req, 'cf', { value: cf });
  const r = await worker.fetch(req, e);
  const text = await r.text();
  return { s: r.status, h: r.headers, text, j: text ? JSON.parse(text) : null };
}
const logged = []; for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = (...a) => logged.push(a);
const noStore = (r) => r.h.get('cache-control') === 'no-store' && !r.h.has('set-cookie');
const cases = [
  ['allowed origin gets the JSON', await call(), (r) => r.s === 200 && r.text === '{"country_code":"PT","country":"Portugal","city":"Lisbon"}' && r.h.get('access-control-allow-origin') === 'https://promptugal.news' && noStore(r)],
  ['www origin allowed, echoed from the list', await call('GET', { origin: 'https://www.promptugal.news' }), (r) => r.s === 200 && r.h.get('access-control-allow-origin') === 'https://www.promptugal.news'],
  ['other origin refused', await call('GET', { origin: 'https://evil.example' }), (r) => r.s === 403 && !r.h.has('access-control-allow-origin') && !r.text.includes('evil') && noStore(r)],
  ['look-alike origin refused', await call('GET', { origin: 'https://promptugal.news.evil.example' }), (r) => r.s === 403],
  ['http origin refused', await call('GET', { origin: 'http://promptugal.news' }), (r) => r.s === 403],
  ['no origin refused', await call('GET', { origin: null }), (r) => r.s === 403],
  ['null origin refused', await call('GET', { origin: 'null' }), (r) => r.s === 403],
  ['preflight allowed', await call('OPTIONS'), (r) => r.s === 204 && r.h.get('access-control-allow-methods') === 'GET, OPTIONS' && r.h.get('access-control-allow-origin') === 'https://promptugal.news' && noStore(r)],
  ['preflight other origin refused', await call('OPTIONS', { origin: 'https://evil.example' }), (r) => r.s === 403],
  ['POST 405', await call('POST'), (r) => r.s === 405 && r.h.get('allow') === 'GET, OPTIONS' && noStore(r)],
  ['HEAD 405', await call('HEAD'), (r) => r.s === 405],
  ['PUT 405', await call('PUT'), (r) => r.s === 405],
  ['other path 404', await call('GET', { path: '/ip' }), (r) => r.s === 404 && noStore(r)],
  ['other path 404 even for POST', await call('POST', { path: '/x' }), (r) => r.s === 404],
  ['query ignored, not echoed', await call('GET', { path: '/?secret=abc' }), (r) => r.s === 200 && !r.text.includes('abc')],
  ['never region, coordinates, postal code, asn, timezone', await call(), (r) => Object.keys(r.j).join() === 'country_code,country,city'],
  ['IP and headers never echoed', await call('GET', { headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9', 'user-agent': 'UA-TEST', referer: 'https://promptugal.news/secret-page' } }), (r) => r.s === 200 && !/203\.0\.113|UA-TEST|secret-page/.test(r.text + [...r.h].join())],
  ['no city: empty string', await call('GET', { cf: { country: 'PT' } }), (r) => r.j.city === '' && r.j.country === 'Portugal'],
  ['unknown country (XX): empty fields', await call('GET', { cf: { country: 'XX', city: 'X' } }), (r) => r.j.country_code === '' && r.j.country === '' && r.j.city === ''],
  ['Tor (T1): empty fields', await call('GET', { cf: { country: 'T1' } }), (r) => r.j.country_code === ''],
  ['no cf at all (local dev)', await call('GET', { cf: null }), (r) => r.s === 200 && r.j.country_code === ''],
  ['city capped at 60 and plain', await call('GET', { cf: { country: 'PT', city: 'A\u0000B‮' + 'c'.repeat(100) } }), (r) => [...r.j.city].length === 60 && r.j.city.startsWith('ABc')],
  ['INCLUDE_CITY missing: city "" and otherwise identical', await call('GET', { e: { ALLOWED_ORIGINS: env.ALLOWED_ORIGINS } }), (r) => r.s === 200 && r.text === '{"country_code":"PT","country":"Portugal","city":""}'],
  ['INCLUDE_CITY "0": city ""', await call('GET', { e: { ...env, INCLUDE_CITY: '0' } }), (r) => r.j.city === '' && r.j.country === 'Portugal'],
  ['INCLUDE_CITY "true": city "" (only exactly "1")', await call('GET', { e: { ...env, INCLUDE_CITY: 'true' } }), (r) => r.j.city === ''],
  ['INCLUDE_CITY " 1": city ""', await call('GET', { e: { ...env, INCLUDE_CITY: ' 1' } }), (r) => r.j.city === ''],
  ['nothing written to the console', [0], () => logged.length === 0],
];
let fail = 0;
for (const [name, r, ok] of cases) { const pass = ok(r); if (!pass) fail++; process.stdout.write(`${pass ? 'pass' : 'FAIL'}  ${name}\n`); }
if (place({ country: 'pt' }).country_code !== '' || plain(' a  b ') !== 'a b') { fail++; process.stdout.write('FAIL  helpers\n'); }
process.stdout.write(`${cases.length - fail}/${cases.length} pass\n`); process.exit(fail ? 1 : 0);
