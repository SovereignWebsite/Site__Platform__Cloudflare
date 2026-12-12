# The broker: runbook

For Dinis and cl-8.cloudflare.conductor. Dashboard paths are as I know them, not yet checked on the screen [to confirm]. Design: [docs/broker/README.md](../../broker/README.md). Nothing here is done by cl-8.cloudflare.broker: it writes the code and never deploys, sets a secret or sees a token.

## Before the first deploy (gates)
1. cl-8.security's pass on this code (files and hashes in README.md here) and the token-shape grep test (`node test.mjs`).
2. cl-8.accountant's pass on the quote (Workers Free, KV Free, Workers Logs Free, Access free seat).
3. Dinis confirms in the dashboard that the Zero Trust free plan gives a seat for him (Zero Trust, Cloudflare One overview shows seats).
4. Every [to confirm] in docs/broker/README.md resolved or accepted by Dinis.
5. Dinis's yes for this deploy, in the conductor's session.

## 1. The read token (Dinis only)
1. Dashboard: Manage Account, Account API Tokens, Create Token, Custom token.
2. Permissions: Zone Read, DNS Read, Workers Scripts Read. Nothing else. Resources: this account; zones one by one once there are any.
3. Expiry: a custom date; 90 days is the suggestion (cl-8.decisions 6317235).
4. Set it as the core's secret yourself: `wrangler secret put CF_API_TOKEN --name cl8-broker-core` on your own machine, or in the dashboard (Workers, cl8-broker-core, Settings, Variables and Secrets). Never through an agent environment's credential form: that injects it into every session on the environment.
5. Also set `ACCOUNT_ID` and `HANDLE_KEY` (a random string, for example 32 random bytes in hex) the same way.

## 2. Deploy (cl-8.cloudflare.conductor only, with Dinis's yes for that deploy)
From a signed commit on dev of this repository, with a deploy token made for that deploy (Workers Scripts Edit, Workers KV Storage Edit) and deleted after:
1. `wrangler kv namespace create cl8-broker-usage`; put its id in core/wrangler.toml locally only (never committed).
2. `cd core && wrangler deploy`; then `cd ../agent-door && wrangler deploy`; then `cd ../people-door && wrangler deploy`. The core first: the doors bind to its entrypoints.
3. Check: the core has no workers.dev address and no preview URL (dashboard, cl8-broker-core, Settings, Domains and Routes); `GET /` on the agent door answers; an unsigned `POST /act` answers 401.
4. Record the commit, the three Worker version ids and the time in the conductor's now.md.

## 3. Access for the people door (Dinis)
1. Zero Trust: choose a team name; Settings, Authentication, add Google (OAuth client of type Web application in Google Cloud, redirect `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`).
2. Workers, cl8-broker-web, Settings, Domains and Routes: turn on Cloudflare Access for the production workers.dev address (not previews). Policy: Allow, include your email only. Copy the application's AUD tag.
3. Set the people door's secrets: `PEOPLE` = `{"<your email>":"owner"}`, `TEAM_DOMAIN` = `https://<team-name>.cloudflareaccess.com`, `ACCESS_AUD` = the AUD tag.
4. Check: open the address, sign in with Google, press Zones.

## 4. Kill switch
Set `BROKER_MODE` to `off` on cl8-broker-core (dashboard, Variables). Every call is refused. Back to `read` to restore. There is no write mode.

## 5. Rolling the token (every 90 days, or at once if a leak is suspected)
1. Dinis creates a new token as in section 1 and sets it as `CF_API_TOKEN` on the core.
2. One `zones.list` through the people door.
3. Dinis deletes the old token in the dashboard.

## 6. Removing an agent
A signed commit removing it from agents.json, reviewed by cl-8.security, and a redeploy of the agent door and the core the same day. At once, if needed: `BROKER_MODE=off`.

## 7. The raw token on the agents' environment
Once the broker holds its own read token, agents read through the broker only. The token injected for api.cloudflare.com on the 'Cloudflare agent' environment is then narrowed to deploying or removed between deploys, at Dinis's word (threat model T6).
