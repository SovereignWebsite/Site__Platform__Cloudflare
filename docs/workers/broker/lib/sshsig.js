// SSH signature checks for the broker's agent door (the same scheme as cl8-fetch, with its own namespace).
// An agent signs method, host, path, timestamp and the body's SHA-256 with its own published key (ssh-keygen -Y sign).
// Keys: Ed25519 or ECDSA P-256. Nothing secret lives here.
const enc = new TextEncoder();
const td = (b) => new TextDecoder().decode(b);
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function reader(bytes) {
  let o = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    u32() { if (o + 4 > bytes.length) throw new Error('short'); const v = dv.getUint32(o); o += 4; return v; },
    raw(n) { if (o + n > bytes.length) throw new Error('short'); const v = bytes.subarray(o, o + n); o += n; return v; },
    str() { return this.raw(this.u32()); },
    done() { return o === bytes.length; },
  };
}
const sshString = (b) => { const out = new Uint8Array(4 + b.length); new DataView(out.buffer).setUint32(0, b.length); out.set(b, 4); return out; };
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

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

function ecdsaRaw(blob) {
  const r = reader(blob);
  const fix = (m) => { let b = m; while (b.length > 32 && b[0] === 0) b = b.subarray(1); if (b.length > 32) throw new Error('bad mpint'); const o = new Uint8Array(32); o.set(b, 32 - b.length); return o; };
  const out = concat(fix(r.str()), fix(r.str()));
  if (!r.done()) throw new Error('trailing');
  return out;
}

// True only for an armored SSHSIG over `message`, by `sshPub`, in `namespace`.
export async function verifySshSig(armored, message, sshPub, namespace) {
  try {
    const body = armored.replace(/-----(BEGIN|END) SSH SIGNATURE-----/g, '').replace(/\s+/g, '');
    const r = reader(b64(body));
    if (td(r.raw(6)) !== 'SSHSIG' || r.u32() !== 1) return false;
    const pub = r.str(), ns = r.str(), reserved = r.str(), hashAlg = r.str(), sig = r.str();
    if (!r.done()) return false;
    const want = parseSshPub(sshPub);
    if (!same(pub, want.blob) || td(ns) !== namespace) return false;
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

export async function canonical(method, host, path, ts, bodyBytes) {
  return enc.encode(`${method}\n${host}\n${path}\n${ts}\n${hex(await crypto.subtle.digest('SHA-256', bodyBytes))}`);
}
