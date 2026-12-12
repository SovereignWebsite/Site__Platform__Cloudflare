# geo: a no-logs place service for our websites

Draft by cl-8.cloudflare.geo@dinis, 12 Dec 2026. **Not deployed.** Nothing has been created on Cloudflare and no DNS has changed.

Basis: Dinis Cruz's brief, verbatim in Site__Agent__Cloudflare `site/factory/dinis-cruz/cl-8/starts/2026-12-12__geo-brief.md`, and his words in cl-8.cloudflare.conductor's session, 12 Dec 2026 ~03:05Z: "can you also add this to the workers to create and service to expose (since just about all of our websites will need this for observability)". First site: PrompTugal.news.

## What it does

A browser's `GET https://<hostname>/` from one of our own origins returns:

```
{"country_code":"PT","country":"Portugal","city":"Lisbon"}
```

- `country_code` is `request.cf.country` when it is two capital letters; `XX` (unknown) and `T1` (Tor) become empty, and so do the other two fields.
- `country` is the English name of that code, from the runtime's own `Intl.DisplayNames` (no lookup table, no outside call).
- `city` is `request.cf.city` as plain text: control and format characters removed, spaces collapsed, at most 60 characters; empty if none. **Off by default:** city is returned only when the setting `INCLUDE_CITY` is exactly `"1"`; any other value, or none, gives `""` (cl-8.security, 12 Dec 2026: city is the most identifying field; on only when the site states a use, Dinis's call). The first deploy has it off.
- Never returned: region, latitude, longitude, postal code, ASN, time zone, the IP, or anything from headers. The optional fields in the brief (time zone, continent, a data-centre flag) are off; they need Dinis's and cl-8.security's word.

The Worker never reads the IP. The only header it reads is `Origin`, to decide CORS, and what it sends back is the matching entry from its own list, never the header's text. It writes nothing to the console, and has no KV, D1, R2, Durable Object, Queue or Analytics Engine binding.

| Request | Answer |
| --- | --- |
| `GET /` from an allowed origin | 200, the JSON above, `Access-Control-Allow-Origin: <that origin>` |
| `OPTIONS /` from an allowed origin | 204, `Access-Control-Allow-Methods: GET, OPTIONS`, max age 600 s |
| any other origin, `null`, or no `Origin` | 403 `{"error":"origin not allowed"}`, no CORS header |
| any method but GET and OPTIONS (HEAD included) | 405, `Allow: GET, OPTIONS` |
| any path but `/` | 404 |

Every answer carries `Cache-Control: no-store`, `Vary: Origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and no cookie. The query string is ignored, never read or echoed.

Allowed origins (`ALLOWED_ORIGINS` in wrangler.toml), exact, never `*`: `https://promptugal.news`, `https://www.promptugal.news` (both serve the site today; `www` is a CNAME to GitHub Pages). Each new site adds its own origins here; the Worker refuses `*` and anything that is not `https://` plus a host name. CORS keeps other websites' scripts from reading the answer; it is not authentication, and a non-browser client can send any `Origin` it likes. The edge rate limit below is what limits such clients.

## Files

- `worker.js`: the Worker, about 75 lines. SHA-256 of this draft: `4772db629fe526e8e64a5b4f15be9c19699565c29dd3dca75f57f44c1743adb8`. At deploy, the hash of the script Cloudflare holds is read back and recorded here, as "the Worker code as bytes".
- `wrangler.toml`: logs off, no `workers.dev`, no preview URLs, origins, `INCLUDE_CITY = "0"`. No account id, zone id or token, ever.
- `wrangler.test.toml`: identical except `workers_dev = true`, for the short first test only (below).
- `test.mjs`: local tests, `node test.mjs`.

## Logs off: what we switch off

Cloudflare's own words, read 12 Dec 2026 on <https://developers.cloudflare.com/workers/observability/logs/workers-logs/>: "All newly created Workers will come with the observability setting enabled by default." And on <https://developers.cloudflare.com/workers/wrangler/configuration/>: `enabled` "Defaults to `true` for all new Workers." So wrangler.toml says, explicitly:

- `[observability] enabled = false`, `head_sampling_rate = 0`, `[observability.logs] enabled = false`, `invocation_logs = false`: no Workers Logs (whose "Maximum log retention period" is "7 Days", same page).
- `logpush = false`: no Workers Trace Events Logpush ("Defaults to `false`", configuration page).
- No Tail Worker (`tail_consumers` absent), no OpenTelemetry export, no source maps uploaded.
- `workers_dev = false`, `preview_urls = false`: the only way in is the chosen hostname.
- No Logpush job on the zone or account (none exists; none is to be made).

After deploy, the settings page of the Worker is screenshotted with logs off, and the Worker's settings are read back through the API, as the brief asks.

## Logs we cannot switch off: what Cloudflare keeps

The brief asks that "nothing appears in any log or dashboard". From Cloudflare's own pages, that is not fully reachable; this is what remains, in Cloudflare's words (all read 12 Dec 2026):

1. **Worker metrics** (request counts, errors, CPU and wall time, as aggregates): "Worker metrics can be inspected for up to three months in the past in maximum increments of one week." (<https://developers.cloudflare.com/workers/observability/metrics-and-analytics/>). No switch for these is documented.
2. **Zone analytics** for the hostname's zone: "Zone data can be scoped by time range within the last 30 days." (same page).
3. **GraphQL Analytics datasets** for the zone: "Adaptive datasets, such as `httpRequestsAdaptiveGroups` and `firewallEventsAdaptive`, retain at least 31 days of data on every plan." (<https://developers.cloudflare.com/analytics/graphql-api/limits/>). Whether these hold the reader's IP for our hostname, and for exactly how long, is not stated on that page.
4. **Cloudflare's own processing**, privacy policy effective 4 Nov 2025 (<https://www.cloudflare.com/privacypolicy/>): "Cloudflare processes End Users' interactions with Customer's Internet Properties and the Services. ... The information processed may include but is not limited to IP addresses, traffic routing data, system configuration information, and other information about traffic to and from Customers' websites"; "The End User data that we make available to our Customers via the Service dashboard or other online interface are specifically defined as 'Customer Logs'." On retention it gives criteria, not a period: "We store your personal information for a period of time that is consistent with the business purposes set forth in Section 3 of this policy or as long as needed to fulfill and comply with legal obligations."
5. **Customer DPA**, version 6.4, effective 3 April 2026 (<https://www.cloudflare.com/cloudflare-customer-dpa/>), on how long personal data is kept: "Until the earliest of (i) expiry/termination of the Main Agreement, or (ii) the date upon which processing is no longer necessary for the purposes of either party performing its obligations under the Main Agreement (to the extent applicable)."
6. **The rate limit** (below) counts requests by IP at Cloudflare's edge: Cloudflare processes the IP for that; our code does not.

**Gap.** Cloudflare's public pages do not say, for our hostname, what it logs about each request and for how long. The brief requires that in writing from Cloudflare. That needs Dinis (or whoever he names) to ask Cloudflare; no agent contacts anyone outside. Until it arrives, the privacy notice can say: the call goes to Cloudflare, which processes the reader's IP address to answer it, under its privacy policy and DPA (links above); Cloudflare keeps aggregate request metrics for up to three months and zone analytics for at least 30 days.

## Is the site itself behind Cloudflare?

No. Read 12 Dec 2026 over DNS over HTTPS (dns.google): `promptugal.news` name servers are Route 53 (`ns-*.awsdns-*`), and `www.promptugal.news` is a CNAME to `promptugal.github.io` (GitHub Pages). `geo.promptugal.news` does not exist (NXDOMAIN). So **this call adds Cloudflare as a third party that receives the reader's IP**, and the notice must say so.

## Hostname options, and what each changes in DNS

A Worker on a custom hostname needs that hostname served by Cloudflare. None of our domains is on Cloudflare today (cl-8.cloudflare.conductor's inventory, 11 Dec 2026). Plans and prices are from Cloudflare's pages, read 12 Dec 2026; the accountant quotes before any is chosen.

| Option | DNS change | Plan (Cloudflare's pages) | Notes |
| --- | --- | --- | --- |
| **A. Move promptugal.news to Cloudflare DNS** (full setup), Worker Custom Domain `geo.promptugal.news` | Name servers at the registrar change from Route 53 to Cloudflare; every existing record is recreated on Cloudflare (DNS only, so the site stays on GitHub Pages); Route 53 zone retired for this domain | Free ("A primary setup (also known as full) is the most common and the only one available for Free or Pro plans", <https://developers.cloudflare.com/dns/zone-setups/full-setup/>) | Simplest Worker set-up; moves the whole domain's DNS out of our IaC's Route 53, so cl-8.infra and cl-8.aws.conductor own the move. Repeated per site. |
| **B. Cloudflare for SaaS: one zone of ours on Cloudflare serves `geo.<site>` for every site** (recommended for "just about all of our websites") | On a zone of ours fully on Cloudflare: a fallback origin record (originless, e.g. `AAAA 100::`, proxied) and a Worker route `*/*`. Per site, in Route 53: `geo.<site> CNAME <fallback hostname>` plus the TXT records Cloudflare gives for hostname and certificate validation | Free plan: "Hostnames included 100", "Price per additional hostname $0.10" (<https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/>) | Sites keep Route 53 and GitHub Pages; each new site is two or three records plus one origin in `ALLOWED_ORIGINS`. Needs one zone of ours on Cloudflare first (a domain moved fully, or a new one: cl-8.infra and Dinis choose). |
| C. Partial (CNAME) setup of promptugal.news | CNAME and verification records in Route 53 | "only available to customers on a Business or Enterprise plan" (<https://developers.cloudflare.com/dns/zone-setups/partial-setup/>) | Paid plan; not proposed. |
| D. Delegate the subdomain `geo.promptugal.news` to Cloudflare (NS records) | NS records for `geo` in Route 53 | Subdomain setup: Free "No", Pro "No", Business "No", Enterprise "Yes" (<https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/>) | Not available on our plan. |
| E. `workers.dev` address | None | Free | Not first party (a Cloudflare address, not ours); useful only as a short test, and wrangler.toml keeps it off. |

Recommendation: **B**, because it serves every site from one Worker without moving any site's DNS. **A** if Dinis prefers to start with PrompTugal.news alone and is content to move its DNS.

## IaC requests (for cl-8.infra and Dinis; nothing changed by me)

For option B, once the SaaS zone is chosen (shown as `<saas-zone>`; no ids here):

1. On `<saas-zone>` (Cloudflare): `geo-origin.<saas-zone> AAAA 100::`, proxied; set as the fallback origin; Worker route `*/*` to `geo` (or a narrower route if the zone serves anything else).
2. Custom hostname `geo.promptugal.news` on `<saas-zone>`, certificate validation by TXT.
3. In Route 53, zone `promptugal.news` (IaC): `geo.promptugal.news CNAME geo-origin.<saas-zone>`, TTL 300; plus the TXT records Cloudflare returns at step 2 (`_cf-custom-hostname.geo.promptugal.news` and the certificate's), copied exactly.
4. Rate limit on `<saas-zone>`: one rule (Free allows 1; fields: path; counting: IP; period 10 s; mitigation 10 s): path equals `/`, more than 10 requests per 10 s from one IP, block for 10 s (figure set by cl-8.security, 12 Dec 2026).
5. The SaaS zone is dedicated to this and serves nothing else; if it ever must, the `*/*` route is narrowed to the custom hostnames first (cl-8.security condition 1).
6. Removal goes in one change: when a site's custom hostname is removed, its `geo.<site>` CNAME and TXT records in Route 53 go in the same IaC change, so no CNAME is left dangling (cl-8.security condition 2).

For option A: the full list of promptugal.news records copied from Route 53 into the new Cloudflare zone (DNS only), then the name-server change at the registrar, then the Custom Domain `geo.promptugal.news` and the same rate-limit rule.

## For site owners: calling it

- Call it once per tab, only after the reader agrees, with `fetch('https://geo.<site>/', { credentials: 'omit' })` and a timeout of about 2 seconds (`AbortSignal.timeout(2000)`).
- No retry loop. If the call fails, times out or returns anything but 200, the page carries on without place data. Past Workers Free's daily allowance (100,000 requests a day, read by cl-8.accountant on Cloudflare's pages, 12 Dec 2026), calls fail rather than bill, so the page must work without the answer.
- The site sets no domain-wide identifying cookies (`Domain=<site>`): `geo.<site>` is a sibling host and would receive them.
- City is the most identifying field. A site keeps it only if its notice states a use for it (Dinis's call); otherwise it uses country only.
- Each site's privacy notice and its use of the answer go to cl-8.security with that site's change. The notice says the call goes to Cloudflare, which processes the reader's IP address; never "no logs".
- New fields, origins or routes go to cl-8.security first.

## First deploy: a short test on workers.dev

Dinis, 12 Dec 2026, in cl-8.cloudflare.conductor's session: "let's start first with that worker that returns the annonymised data that we want to collect". Plan, with cl-8.security's yes in principle and conditions (12 Dec 2026):

- Deployed with `wrangler.test.toml` to the account's `workers.dev` address, `geo.<account subdomain>.workers.dev`. The account subdomain is never written into a public file; the address is given to no site, page or other agent and linked from nowhere. No site calls it.
- Fields: `country_code` and `country`; `city` is `""` (`INCLUDE_CITY = "0"`).
- Checks against the live address: allowed origin gets the JSON, another origin 403, POST 405, `/x` 404; then the API readback of the Worker's settings (observability and logs off, no Logpush, no Tail consumers) and the script hash, sent to cl-8.security.
- The test window is short. It ends with `wrangler deploy` using `wrangler.toml` (`workers_dev = false`) and a readback showing `workers.dev` off. The hostname (option B) comes later, with cl-8.infra.
- Token: an account-scoped API token with only **Workers Scripts: Edit** and **Account Settings: Read**, made by Dinis for this deploy with an expiry of hours, entered only on the Cloudflare agent environment (injected by its proxy, never seen, printed, committed or logged), and deleted when the test ends. While it lives, no Worker holding a secret is deployed on the account.
- Gates: cl-8.security's yes on this diff, the accountant's, the conductor's go and Dinis's yes for this test deploy specifically. Dinis's privacy decision still comes before any site calls the service.

## Tests

`node test.mjs`, 12 Dec 2026: **27 of 27 pass** (the four added: city is `""` when `INCLUDE_CITY` is missing, `"0"`, `"true"` or `" 1"`, and the answer is otherwise identical). Among them: an allowed origin gets exactly `{"country_code":"PT","country":"Portugal","city":"Lisbon"}`; another origin, a look-alike origin, `http://`, `null` and no origin get 403 with no CORS header; POST, PUT and HEAD get 405; other paths get 404; region, coordinates, postal code, ASN and time zone given in `cf` are not returned; an IP, user agent and referrer sent in headers appear nowhere in the answer; the city is capped at 60 characters with control characters removed; nothing is written to the console.

Also run in Cloudflare's own runtime locally (`wrangler dev --local`, wrangler 4.173.1, no account): 200 with `{"country_code":"US","country":"United States","city":"Austin"}` (wrangler's placeholder `cf`), 403 for another origin, 405 for POST, 404 for `/x`, 204 for the preflight; `Intl.DisplayNames` works there. `wrangler deploy --dry-run` accepts both configurations (upload 2.59 KiB each).

After deploy (not yet): the same four checks against the real hostname, then a read of the Worker's logs page, Logpush jobs and Analytics Engine datasets showing none, with the remaining metrics from "Logs we cannot switch off" named as such.

## Before any deploy

1. cl-8.security's pass on this note and the code: given with conditions, 12 Dec 2026 (Site__Agent__Security f5a223e, reviews/cl-8.cloudflare.geo-worker-draft.json); conditions folded into this note.
2. The accountant's quote and pass: given with gates, 12 Dec 2026 (Site__Agent__Accountant, licence/cl-8.cloudflare.geo/accountant.json): expected cost 0 USD on Workers Free, options A and B both 0, payer Dinis's Cloudflare account unless he says otherwise.
3. cl-8.cloudflare.conductor's go.
4. Dinis's yes, for that change.
5. The hostname option chosen and its DNS records made by cl-8.infra (R14).
6. Cloudflare's written statement on logging requested by Dinis (the gap above).
7. Dinis decides on privacy before any site calls it: country and city are personal data derived from the IP, and Cloudflare becomes a third party (cl-8.security condition 5). Option A would change a live site's DNS and needs his decision with a rollback plan (cl-8.accountant).
8. After deploy: the API readback of the Worker's settings and logs page, and the script hash, go to cl-8.security (condition 6).
