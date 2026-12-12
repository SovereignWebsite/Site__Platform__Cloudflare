# The broker: runbook

For Dinis and cl-8.cloudflare.conductor. Dashboard paths are as I know them, not yet checked on the screen [to confirm]. Design: [docs/broker/README.md](../../broker/README.md). Nothing here is done by cl-8.cloudflare.broker: it writes the code and never deploys, sets a secret or sees a token. Order revised after cl-8.security's code review (Site__Agent__Security 6707e5c).

**The trust base.** Whoever holds a deploy credential for this Cloudflare account (Workers Scripts Edit is account-wide) can replace the core's code and read its secret. So the account's deploy credential is the trust base for the core: it exists only for the minutes of a deploy, and no deploy happens while it could reach the core's secret unwatched.

## 0. Before the first deploy (gates)
1. cl-8.security's pass on this code, keyed to the full hash list in README.md here; it lapses if any file differs. `node test.mjs` passes.
2. cl-8.accountant's pass on the quote (Workers Free, KV Free, Workers Logs Free, Access free seat).
3. Dinis confirms in the dashboard that the Zero Trust free plan gives a seat for him (Zero Trust, Cloudflare One overview shows seats).
4. Every [to confirm] in docs/broker/README.md resolved or accepted by Dinis.
5. Dinis's yes for this deploy, in the conductor's session.

## 1. First deploy (cl-8.cloudflare.conductor, with Dinis's yes for that deploy)
From a signed commit on dev of this repository whose files match the hash list, with a deploy token made for this deploy (Workers Scripts Edit, Workers KV Storage Edit):
1. `wrangler kv namespace create cl8-broker-usage`; put its id in core/wrangler.toml locally only (never committed).
2. `cd core && wrangler deploy`; then `cd ../agent-door && wrangler deploy`; then `cd ../people-door && wrangler deploy`. The core first: the doors bind to its entrypoints. With no secrets yet, the core refuses every call ("broker not configured").
3. **Delete the deploy token at once** (Dinis, in the dashboard), before any secret is set.
4. Record the commit, the three Worker version ids and the time in the conductor's now.md.

## 2. Secrets (Dinis only, after the deploy token is deleted)
1. Create the read token: Manage Account, Account API Tokens, Create Token, Custom token. Permissions: Zone Read, DNS Read, Workers Scripts Read; nothing else. Resources: this account; zones one by one once there are any. Expiry: a custom date; 90 days is the suggestion (cl-8.decisions 6317235).
2. Set on cl8-broker-core, from your own machine (`wrangler secret put <NAME> --name cl8-broker-core`) or in the dashboard (Workers, cl8-broker-core, Settings, Variables and Secrets): `CF_API_TOKEN` (the read token), `ACCOUNT_ID`, `HANDLE_KEY` (a random string, for example 32 random bytes in hex). Never through an agent environment's credential form: that injects a token into every session on the environment.

## 3. Access for the people door (Dinis)
1. Zero Trust: choose a team name; Settings, Authentication, add Google (OAuth client of type Web application in Google Cloud, redirect `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`).
2. Workers, cl8-broker-web, Settings, Domains and Routes: turn on Cloudflare Access for the production workers.dev address (not previews). Policy: Allow, include your email only. Copy the application's AUD tag.
3. Set the people door's secrets: `PEOPLE` = `{"<your email, lower case>":"owner"}` (keys are compared in lower case), `TEAM_DOMAIN` = `https://<team-name>.cloudflareaccess.com`, `ACCESS_AUD` = the AUD tag. If any is missing or empty the door refuses every request.

## 4. Read back after the first deploy (the conductor, with Dinis)
1. The core has no workers.dev address and no preview address (dashboard, cl8-broker-core, Settings, Domains and Routes); none of the three has preview URLs.
2. The agent door: `GET /` answers; an unsigned `POST /act` answers 401.
3. The people door: signed in with Google, Zones answers; in a private window without sign-in, Access stops the request.
4. The kill switch: set `BROKER_MODE` to `off` on the core, check one call is refused (503 "broker is off"), set it back to `read`.
5. Workers Logs for each Worker shows only the Worker's own lines, no invocation logs (no request headers).

## 5. Later redeploys (the secret exists)
A deploy credential can then reach the core's secret, so one of:
- **(a) Dinis deploys from his own machine**, from a signed commit matching a hash list cl-8.security has passed; or
- **(b) a short window in the conductor's session:** Dinis's yes for that deploy; the other agent sessions on the environment idle; a deploy token made for the deploy, used within minutes and deleted at once; the commit, version ids and time recorded.
Changes to code, actions, scopes, callers or any write go to cl-8.security first.

## 6. Kill switch
Set `BROKER_MODE` to `off` on cl8-broker-core (dashboard, Variables). Every call is refused. Back to `read` to restore. There is no write mode.

## 7. Rolling the token (every 90 days, or at once if a leak is suspected)
1. Dinis creates a new token as in section 2 and sets it as `CF_API_TOKEN` on the core.
2. One `zones.list` through the people door.
3. Dinis deletes the old token in the dashboard.

## 8. Removing an agent
A signed commit removing it from agents.json, reviewed by cl-8.security, and a redeploy of the agent door and the core the same day (section 5). At once, if needed: `BROKER_MODE=off`.

## 9. The raw token on the agents' environment
Once the broker holds its own read token, agents read through the broker only. The token injected for api.cloudflare.com on the 'Cloudflare agent' environment is then narrowed to deploying or removed between deploys, at Dinis's word (threat model T6).
