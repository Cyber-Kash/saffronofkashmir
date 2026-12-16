/* Cloudflare Access check for /api/admin/* (run guide P2-09).

   Access sits in front of these paths and only lets the owner through, then
   adds a signed token in the Cf-Access-Jwt-Assertion header. Checking that
   token here as well means a request that somehow reaches the Worker without
   passing Access (a routing mistake, a later edit to the Access app) is still
   refused. It fails closed: no settings, no token, or any doubt means 403.

   ACCESS_TEAM_DOMAIN and ACCESS_AUD are plain vars in wrangler.jsonc. Neither
   is a secret: the team domain shows in every Access login page and the AUD
   tag travels inside every token. */

const CERT_TTL_MS = 60 * 60 * 1000;
let certCache = { team: null, at: 0, keys: [] };

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
}

async function loadKeys(team, force) {
  if (!force && certCache.team === team && Date.now() - certCache.at < CERT_TTL_MS && certCache.keys.length) {
    return certCache.keys;
  }
  const res = await fetch('https://' + team + '/cdn-cgi/access/certs');
  if (!res.ok) throw new Error('certs ' + res.status);
  const body = await res.json();
  certCache = { team: team, at: Date.now(), keys: Array.isArray(body.keys) ? body.keys : [] };
  return certCache.keys;
}

export async function verifyAccess(request, env) {
  const team = env.ACCESS_TEAM_DOMAIN, aud = env.ACCESS_AUD;
  if (!team || !aud) return { ok: false, reason: 'access not configured' };
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, reason: 'no token' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed token' };

  let header, payload;
  try {
    header = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch (e) {
    return { ok: false, reason: 'malformed token' };
  }
  if (header.alg !== 'RS256' || !header.kid) return { ok: false, reason: 'unexpected algorithm' };

  try {
    let keys = await loadKeys(team, false);
    let jwk = keys.find(function (k) { return k.kid === header.kid; });
    if (!jwk) {                       // keys rotate; refetch once before refusing
      keys = await loadKeys(team, true);
      jwk = keys.find(function (k) { return k.kid === header.kid; });
    }
    if (!jwk) return { ok: false, reason: 'unknown key' };
    const key = await crypto.subtle.importKey(
      'jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(parts[0] + '.' + parts[1]);
    const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), signed);
    if (!good) return { ok: false, reason: 'bad signature' };
  } catch (e) {
    return { ok: false, reason: 'could not verify' };
  }

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (auds.indexOf(aud) === -1) return { ok: false, reason: 'wrong audience' };
  if (payload.iss !== 'https://' + team) return { ok: false, reason: 'wrong issuer' };
  if (typeof payload.exp !== 'number' || payload.exp <= now) return { ok: false, reason: 'expired' };
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) return { ok: false, reason: 'not yet valid' };
  return { ok: true, email: payload.email || null };
}
