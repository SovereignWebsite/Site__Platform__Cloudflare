// Who signed each new commit. Seeded by SovereignWebsite__IaC (incident 2026-11-22__pushed-before-key-published:
// a site went live from commits signed by a key not yet published; nothing refused it).
// Dinis Cruz, 22 Nov 2026, in factory.d's session: "Yes to the sign check. Yes to the org apply to the sites already there."
//
// Usage: node .github/ci/signers.mjs <before> <after>     (in CI the range is set by the last deploy, R-031; <before> is unused there)
// For each new commit (merges skipped):
//   - with an Agent: trailer: it must carry a git SSH signature by that agent's live key, and its Claude-Session:
//     must be the session published with that key. A key counts if it is live in the Factory's team/keys.json
//     (fetched from its dev branch now, so a key not yet published fails), or published by this repository
//     itself, one file per agent at site/keys/<name>.json (<name> is the agent id before the @, e.g.
//     site/keys/strategy.b.json), as the files were BEFORE the commit (its first parent), so a commit cannot
//     vouch for itself. Dinis, 23 Nov 2026 (record 2026-11-23__asks-2-8-31-revised): agents publish their keys
//     in their own repositories. The one exception, as the Factory's keys rule: a commit that only adds one new
//     file site/keys/<name>.json, for the agent named in its own Agent: trailer, verifies against that key alone
//     (an agent publishing its own key). A site key for an agent that has a live entry with a different key in
//     the Factory's team/keys.json does not count: a site cannot claim a team identity it does not hold;
//   - without one: a person's commit (an owner editing on GitHub, or the Factory's own seeding). It must be signed
//     and verified by GitHub (asked through the API with the workflow's token); it is listed in the summary. The same
//     holds for a commit with an Agent: trailer that no published key signed but GitHub verifies: an owner's own
//     assistant working under the owner's account (kate-curtis-evans.b, 24 Nov 2026). Two conditions (record
//     2026-11-24__block-05): no name in the trailer may have a live published key (that key is still required), and
//     the verified login must be a person named in this repository's .github/ci/people.json (as at the parent
//     commit), never the shared "claude" login, a [bot] or any account GitHub does not call a User. It is listed as
//     that person's commit, never as the agent's;
//   - "Owner override: <quote>, <where>" in the message lets a commit through that would otherwise fail; it is listed.
// A pinned repository (.github/ci/signers-pin.json, {"agents": [...]}, as at the commit's parent, so a commit cannot
// pin or unpin itself) accepts only commits signed by the keys of the agents it names. A person's verified commit and
// an owner override no longer pass; without an Agent: trailer only the Factory's App passes. On GitHub several agents
// share one owner's login, so a signature is the only thing that tells them apart (security.aws.a, 30 Nov 2026, for
// roles.aws.platform; Dinis, 30 Nov 2026 23:26 UTC in a.conductor.aws's session: "yes on 1", to isolate the admin repository).
// Range (R-031, security.aws.a, 1 Dec 2026): every commit reachable from the new head and not from the last deployed
// commit: the head of the newest successful pages.yml run on dev started by a push (so its signer check ran), read
// from the Actions API, which agents cannot write, and only if it is an ancestor of the new head. Tags are not used:
// anyone who can push can make one. With no such run, the whole history from the head. Never only the push's range.
// Keys are read fresh from the GitHub API at the Factory's dev head (raw.githubusercontent.com is cached for minutes),
// and that commit is named in the summary; without a token (a local run), from the raw address.
// Exit 1 on any refusal, so the deploy that follows does not run. Prints no secret. Needs git and ssh-keygen.
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, appendFileSync, mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, createPublicKey } from 'node:crypto';

export const KEYS_URL = 'https://raw.githubusercontent.com/SovereignWebsite/SovereignWebsite__IaC/dev/team/keys.json';
export const KEYS_API = 'https://api.github.com/repos/SovereignWebsite/SovereignWebsite__IaC/contents/team/keys.json?ref=dev';
export const KEYS_HEAD = 'https://api.github.com/repos/SovereignWebsite/SovereignWebsite__IaC/commits/dev';
// The last deployed commit: the head of the newest successful push-started run of the workflow on dev that is an
// ancestor of head and present here. runs(): the Actions API's list (with the token, else unauthenticated: the
// repositories are public). null when there is none: then the whole history is checked.
export async function lastDeployed({ cwd = process.cwd(), head = 'HEAD', runs, trusted = () => true }) {
  const ok = (sha) => spawnSync('git', ['merge-base', '--is-ancestor', sha, head], { cwd }).status === 0;
  for (const r of (await runs().catch(() => [])) || []) if (r?.head_sha && /^[0-9a-f]{40}$/.test(r.head_sha) && r.event === 'push' && r.conclusion === 'success' && ok(r.head_sha) && trusted(r.head_sha)) return r.head_sha;
  return null;
}
// Every network call goes through this: a 15 s time limit, three tries with a short wait, and on failure an error that
// names the route, never Node's bare "fetch failed" (Site__Agent__Librarian, 2-3 Dec 2026: about 2 runs in 3 died that way).
export async function fetchRetry(url, init = {}, route = url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }); }
    catch (e) { last = e; if (i < tries - 1) await new Promise((r) => setTimeout(r, 1000 * (i + 1))); }
  }
  throw new Error(`${route}: no answer after ${tries} tries (${last?.cause?.code || last?.name || last?.message || 'network error'})`);
}
// A site deploys from pages.yml; a home (pages: false) has none, so its own signers.yml runs mark what was checked.
// A home trusts such a run only if signers.mjs and signers.yml at its head are versions the IaC itself seeded (git blob
// ids in its seed/managed-history.json), so a run whose check or workflow was changed cannot mark commits as checked;
// any doubt, or no list, means the whole history is checked (cl-4.security, record 2026-12-03__factory-f1-signers-network).
// The ancestor rule stays meaningful because dev refuses force pushes (ruleset dev-safe).
export const MANAGED_URL = 'https://raw.githubusercontent.com/SovereignWebsite/SovereignWebsite__IaC/dev/seed/managed-history.json';
export const HOME_FILES = ['.github/ci/signers.mjs', '.github/workflows/signers.yml'];
export function managedAt(cwd, versions) {
  return (sha) => HOME_FILES.every((f) => {
    const b = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${sha}:${f}`], { cwd, encoding: 'utf8' });
    return b.status === 0 && (versions[f] || []).includes(b.stdout.trim());
  });
}
export async function managedVersions() {
  try { const r = await fetchRetry(MANAGED_URL, {}, "the IaC's seed/managed-history.json"); return r.ok ? (await r.json()).versions || null : null; } catch { return null; }
}
export const runsWorkflow = (cwd = process.cwd()) => (existsSync(join(cwd, '.github/workflows/pages.yml')) ? 'pages.yml' : 'signers.yml');
export const actionsRuns = (repo, token, workflow = 'pages.yml') => async () => {
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?branch=dev&event=push&status=success&per_page=30`;
  for (const auth of token ? [true, false] : [false]) {
    const r = await fetchRetry(url, { headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), accept: 'application/vnd.github+json', 'user-agent': 'sws-signers' } }, `the Actions runs of ${workflow}`).catch(() => null);
    if (r?.ok) return (await r.json()).workflow_runs || [];
  }
  return [];
};
// The Factory's team/keys.json, fresh: the GitHub API with the workflow's token (tried twice), else the raw address.
export async function readKeys() {
  if (process.env.SIGNERS_KEYS_FILE) return { text: readFileSync(process.env.SIGNERS_KEYS_FILE, 'utf8'), at: 'a local file' };
  if (process.env.GH_TOKEN) {
    const h = { authorization: `Bearer ${process.env.GH_TOKEN}`, 'user-agent': 'sws-signers', 'cache-control': 'no-cache' };
    for (let i = 0; i < 2; i++) {
      const c = await fetchRetry(KEYS_HEAD, { headers: { ...h, accept: 'application/vnd.github+json' } }, "the Factory's dev head").catch(() => null);
      const sha = c?.ok ? (await c.json()).sha : null;
      if (!sha) continue;
      const r = await fetchRetry(`${KEYS_API.split('?')[0]}?ref=${sha}`, { headers: { ...h, accept: 'application/vnd.github.raw+json' } }, "the Factory's team/keys.json (API)").catch(() => null);
      if (r?.ok) return { text: await r.text(), at: `SovereignWebsite__IaC ${sha.slice(0, 12)}` };
    }
    throw new Error("the Factory's team/keys.json: the GitHub API did not answer");
  }
  const r = await fetchRetry(KEYS_URL, {}, "the Factory's team/keys.json (raw)"); if (!r.ok) throw new Error(`the Factory's team/keys.json: HTTP ${r.status}`); return { text: await r.text(), at: 'raw.githubusercontent.com (cached)' };
}
// Infra overrides: org/signer-overrides.json in the IaC names commits that infra has accepted, per repository, when a
// commit can never pass (e.g. signed before its key was published) and history cannot be rewritten. Only the infra agents
// may change org/ (policy/abp.json); only this check reads it. Dinis, 8 Dec 2026 01:18 UTC, in b.maestro's session:
// "the infrastructure needs to fix this and override it ... only the infrastructure should be making these changes".
// If the file cannot be read, nothing is overridden (the safe side).
export const OVERRIDES_PATH = 'org/signer-overrides.json';
export async function readOverrides(repo) {
  const pick = (text) => { try { const d = JSON.parse(text); return new Map((Array.isArray(d.overrides) ? d.overrides : []).filter((o) => o && o.repo === repo && /^[0-9a-f]{40}$/.test(o.commit || '')).map((o) => [o.commit, o])); } catch { return new Map(); } };
  if (process.env.SIGNERS_OVERRIDES_FILE) return pick(readFileSync(process.env.SIGNERS_OVERRIDES_FILE, 'utf8'));
  if (!repo) return new Map();
  const api = `https://api.github.com/repos/SovereignWebsite/SovereignWebsite__IaC/contents/${OVERRIDES_PATH}?ref=dev`;
  const raw = `https://raw.githubusercontent.com/SovereignWebsite/SovereignWebsite__IaC/dev/${OVERRIDES_PATH}`;
  const h = process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}`, 'user-agent': 'sws-signers', accept: 'application/vnd.github.raw+json', 'cache-control': 'no-cache' } : null;
  const r = await (h ? fetchRetry(api, { headers: h }, "the IaC's signer overrides (API)") : fetchRetry(raw, {}, "the IaC's signer overrides (raw)")).catch(() => null);
  return r?.ok ? pick(await r.text()) : new Map();
}
export const SITE_KEYS = 'site/keys';
// The people whose own GitHub-verified commits may carry an assistant's Agent: trailer: {"people": ["<github login>"]}.
export const PEOPLE = '.github/ci/people.json';
// A named person: GitHub calls the account a User, and it is not Claude's shared signer or a bot.
// The Factory's own App, which seeds and refreshes files in every site (Org apply); its commits carry no Agent: trailer.
export const FACTORY_BOT = 'agenticcells-site-factory[bot]';
export const PIN = '.github/ci/signers-pin.json';
export const isPerson = (p) => !!p?.login && p.type === 'User' && p.login.toLowerCase() !== 'claude' && !/\[bot\]$/i.test(p.login);
const keyFile = (agent) => `${SITE_KEYS}/${agent.split('@')[0]}.json`;
const AGENT = /^[a-z0-9]+(?:[.-][a-z0-9]+)*@[a-z0-9.-]+$/i;
const live = (k) => k.status !== 'superseded' && k.status !== 'retired';
// A key's signing fingerprint, worked out from the key itself (sha256 of its public key), never read from the file.
const fp = (k) => { try { return `sha256:${createHash('sha256').update(createPublicKey(k.bundle?.sign ?? k.public_key?.sign).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16)}`; } catch { return null; } };
const lines = (s) => (s ? s.split('\n').map((x) => x.trim()).filter(Boolean) : []);

// keys: the Factory's team/keys.json entries. personVerified(sha): { verified, login } from GitHub, for commits with no Agent:.
export async function checkSigners({ cwd = process.cwd(), before, after, keys, personVerified, since = null, infra = new Map() }) {
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  // A push that creates the branch (before all zeros) checks its whole history; a force push whose old head is gone checks only the new head.
  const known = (r) => { try { git('rev-parse', '--verify', '--quiet', `${r}^{commit}`); return true; } catch { return false; } };
  const range = before && !/^0+$/.test(before) ? (known(before) ? `${before}..${after}` : `${after}^!`) : after;
  // Since the last deploy: every commit reachable from the head and not from that tag (a force push included).
  const commits = since && known(since) ? lines(git('rev-list', '--no-merges', after, '--not', since)) : lines(git('rev-list', '--no-merges', range));
  const dir = mkdtempSync(join(tmpdir(), 'signers-'));
  const tryGit = (...a) => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  // The keys this repository publishes at a revision: every site/keys/<name>.json whose agent matches its file name.
  const keysAt = (rev) => {
    const names = lines(tryGit('ls-tree', '--name-only', `${rev}:${SITE_KEYS}`) || '').filter((f) => /^[a-z0-9.-]+\.json$/.test(f));
    return names.flatMap((f) => { try { const k = JSON.parse(tryGit('show', `${rev}:${SITE_KEYS}/${f}`)); return k && k.agent && keyFile(k.agent) === `${SITE_KEYS}/${f}` ? [k] : []; } catch { return []; } });
  };
  // A site cannot claim a team identity it does not hold: a site key whose agent has a live entry in the Factory's
  // team/keys.json with a different key does not count (security.b, review 029 on aef6bcc).
  const factoryFps = new Map();
  for (const k of keys.filter(live)) { if (!factoryFps.has(k.agent)) factoryFps.set(k.agent, new Set()); factoryFps.get(k.agent).add(fp(k)); }
  // The people this repository names, as at a revision (lower case).
  const peopleAt = (rev) => { try { const d = JSON.parse(tryGit('show', `${rev}:${PEOPLE}`)); return new Set((d.people || []).filter((x) => typeof x === 'string').map((x) => x.toLowerCase())); } catch { return new Set(); } };
  // The agents a pinned repository accepts, as at a revision; null when it is not pinned.
  const pinAt = (rev) => { const t = tryGit('show', `${rev}:${PIN}`); if (t === null) return null; try { const d = JSON.parse(t); return new Set((Array.isArray(d.agents) ? d.agents : []).filter((a) => typeof a === 'string' && AGENT.test(a))); } catch { return new Set(); } };
  const notClaimed = (list) => list.filter((k) => !factoryFps.has(k.agent) || factoryFps.get(k.agent).has(fp(k)));
  let n = 0;
  // An allowed-signers file and the sessions published with each key, for one list of keys.
  const signersFor = (list) => {
    const rows = [], sessionOf = new Map();
    for (const k of list.filter(live)) {
      const pem = k.bundle?.sign ?? k.public_key?.sign;
      if (!k.agent || !AGENT.test(k.agent) || !pem) continue;
      try {
        const f = join(dir, `${n++}.pem`); writeFileSync(f, pem);
        const ssh = execFileSync('ssh-keygen', ['-i', '-m', 'PKCS8', '-f', f], { encoding: 'utf8' }).trim().split(' ').slice(0, 2).join(' ');
        rows.push(`${k.agent} namespaces="git" ${ssh}`);
        if (!sessionOf.has(k.agent)) sessionOf.set(k.agent, new Set());
        if (k.session) sessionOf.get(k.agent).add(k.session);
      } catch { /* an unreadable key verifies nothing */ }
    }
    const file = join(dir, `allowed-${n++}`); writeFileSync(file, rows.join('\n') + '\n');
    return { file, sessionOf };
  };
  // An agent publishing its own key: the commit only adds one new file, site/keys/<name>.json, for the trailer's agent.
  const selfPublished = (c, agent) => {
    const changes = lines(git('diff-tree', '--no-commit-id', '--name-status', '-r', c));
    if (changes.length !== 1 || changes[0] !== `A\t${keyFile(agent)}`) return null;
    try { const k = JSON.parse(git('show', `${c}:${keyFile(agent)}`)); return k.agent === agent ? k : null; } catch { return null; }
  };
  try {
    const ok = [], people = [], overrides = [], refused = [];
    for (const c of commits) {
      const short = c.slice(0, 7), subject = git('log', '-1', '--format=%s', c), body = git('log', '-1', '--format=%B', c);
      const agents = lines(git('log', '-1', '--format=%(trailers:key=Agent,valueonly)', c));
      const sessions = lines(git('log', '-1', '--format=%(trailers:key=Claude-Session,valueonly)', c));
      const override = (body.match(/^Owner override:\s*(.+)$/m) || [])[1];
      let why = null;
      const pin = pinAt(`${c}^`);
      const pinned = (list) => (pin ? list.filter((k) => pin.has(k.agent)) : list);
      if (agents.length) {
        const own = agents.length === 1 ? selfPublished(c, agents[0]) : null;
        const { file: allowed, sessionOf } = signersFor(pinned(own ? notClaimed([own]) : [...keys, ...notClaimed(keysAt(`${c}^`))]));
        const v = spawnSync('git', ['-c', 'gpg.format=ssh', '-c', 'gpg.ssh.program=ssh-keygen', '-c', `gpg.ssh.allowedSignersFile=${allowed}`, 'verify-commit', c], { cwd, encoding: 'utf8' });
        const principal = (`${v.stdout}\n${v.stderr}`.match(/Good "git" signature for (\S+)/) || [])[1];
        if (v.status !== 0) {
          // No published key signed it. If GitHub verifies it as a person's own signed commit (an owner's own assistant
          // working under the owner's account, e.g. "Agent: Claude Code"), it is that person's commit: listed, not refused.
          // Only for names with no published key: a name with a live key still needs that key (emily.b, 24 Nov 2026).
          const published = new Set([...keys, ...keysAt(`${c}^`)].filter(live).map((k) => k.agent));
          const p = pin || agents.some((a) => published.has(a)) ? null : await personVerified(c);
          if (p?.verified && isPerson(p) && peopleAt(`${c}^`).has(p.login.toLowerCase())) { people.push(`${short} by ${p.login}, a person's commit GitHub verified (its Agent: ${agents.join(', ')} has no published key): ${subject}`); continue; }
          why = pin ? `Agent: ${agents.join(', ')}, but this repository is pinned (${PIN}) to ${[...pin].join(', ') || 'no agent'}, and no key of theirs signed it` : `Agent: ${agents.join(', ')}, but not signed by a key published in the Factory's team/keys.json or this repository's ${SITE_KEYS}/, nor (for a name with no published key) a commit GitHub verified for a person named in ${PEOPLE}`;
        }
        else if (agents.length !== 1 || agents[0] !== principal) why = `signed by ${principal}, Agent: ${agents.join(', ')}`;
        else if (sessions.length !== 1 || !(sessionOf.get(principal) || new Set()).has(sessions[0])) why = `Claude-Session: missing or not the session published with ${principal}'s key`;
        else { ok.push(`${short} ${principal}`); continue; }
      } else {
        const p = await personVerified(c);
        // GitHub verifies Claude's built-in signer as the shared login "claude": leaving out the Agent: trailer must not
        // make such a commit a person's (kate-curtis-evans.b, 24 Nov 2026). Only a GitHub User or the Factory's App counts.
        if (p?.verified && ((isPerson(p) && !pin) || (p.login === FACTORY_BOT && p.type === 'Bot'))) { people.push(`${short} by ${p.login}: ${subject}`); continue; }
        if (pin && p?.verified) { refused.push(`${short} ${subject}: no Agent: trailer, and this repository is pinned (${PIN}): only its agents' keys or the Factory's App`); continue; }
        why = p?.verified ? `no Agent: trailer, and GitHub verifies it as ${p.login || 'an unknown account'}, which is not a person or the Factory's App` : 'no Agent: trailer and not a commit GitHub verified';
      }
      const io = infra.get(c);
      if (io) { overrides.push(`${short} (${why}); infra override (${OVERRIDES_PATH}): ${io.reason || ''}${io.words ? ` (${io.words})` : ''}`); continue; }
      if (override && !pin) overrides.push(`${short} (${why}); Owner override: ${override}`);
      else refused.push(`${short} ${subject}: ${why}`);
    }
    return { checked: commits.length, ok, people, overrides, refused };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function summary(r) {
  const l = [`### Signers: ${r.checked} new commit(s)`];
  if (r.ok.length) l.push(`- signed by a published agent key: ${r.ok.join('; ')}`);
  for (const x of r.people) l.push(`- a person's commit, verified by GitHub: ${x}`);
  for (const x of r.overrides) l.push(`- **override:** ${x}`);
  for (const x of r.refused) l.push(`- **refused:** ${x}`);
  if (r.refused.length) l.push('\nNot deployed. Publish the agent\'s key first (in this repository, alone in its own commit, at site/keys/<name>.json; or in the Factory\'s team/keys.json), or record the owner\'s override in the commit message: "Owner override: <their words>, <where>".');
  return l.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [before, after = 'HEAD'] = process.argv.slice(2);
  const out = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + '\n'); };
  try {
    const { text, at } = await readKeys();
    const doc = JSON.parse(text), keys = Array.isArray(doc) ? doc : doc.keys || [];
    const personVerified = async (sha) => {
      if (!process.env.GH_TOKEN || !process.env.REPO) return null;
      const r = await fetchRetry(`https://api.github.com/repos/${process.env.REPO}/commits/${sha}`, { headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'sws-signers' } }, `GitHub's record of commit ${sha.slice(0, 12)}`);
      if (!r.ok) return null;
      const j = await r.json();
      return { verified: j.commit?.verification?.verified === true, login: j.author?.login || j.commit?.author?.name, type: j.author?.type };
    };
    // Local (tools/check.sh, SIGNERS_LOCAL=1): only the commits not yet pushed, before..after. Never in GitHub Actions,
    // where the deploy always works out its own range (R-031).
    const local = process.env.SIGNERS_LOCAL === '1' && process.env.GITHUB_ACTIONS !== 'true';
    const since = !local && process.env.REPO ? await lastDeployed({ head: after, runs: actionsRuns(process.env.REPO, process.env.GH_TOKEN, runsWorkflow()), trusted: runsWorkflow() === 'pages.yml' ? () => true : await (async () => { const v = await managedVersions(); return v ? managedAt(process.cwd(), v) : () => false; })() }) : null;
    // No deployed ancestor: the whole history from the head, never only this push's range (R-031).
    const infra = await readOverrides(process.env.REPO);
    const r = await checkSigners({ before: local ? before : since ? null : undefined, after, keys, personVerified, since, infra });
    out(`Keys: the Factory's team/keys.json at ${at}. Range: ${local ? `the commits not yet pushed (${before.slice(0, 12)}..${after})` : since ? `every commit since the last deployed commit ${since.slice(0, 12)}` : 'the whole history (no earlier deploy found)'}.`);
    out(summary(r));
    process.exit(r.refused.length ? 1 : 0);
  } catch (err) {
    // Safe side: if the keys cannot be read, nothing is deployed.
    out(`### Signers\n- **could not check:** ${err.message}. Not deployed; run again once the Factory answers.`);
    process.exit(1);
  }
}
