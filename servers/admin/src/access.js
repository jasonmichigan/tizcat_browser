// Who is asking: Cloudflare Access sits in front of admin.tizcat.com and
// lets through only the staff emails in its policy, after a one-time code.
// Every request it lets through carries its signed token
// (Cf-Access-Jwt-Assertion). This Worker checks that token again itself
// (signature with the team's published keys, audience, issuer, time) and
// that the email is on its own staff list, so a mistake in the Access
// policy can never open the page to anyone else.

const KEYS_FOR = 3600_000;          // keep the team's keys an hour
const SKEW = 60;                    // seconds of clock difference allowed

let cache = { at: 0, team: "", keys: [] };
let source = async (team) => {
  const answer = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!answer.ok) {
    throw new Error(`Access keys: HTTP ${answer.status}`);
  }
  const body = await answer.json();
  return Array.isArray(body.keys) ? body.keys : [];
};

// For the tests only: where the keys come from.
export function setKeySource(fn) {
  source = fn;
  cache = { at: 0, team: "", keys: [] };
}

// The team's keys, fetched again after an hour, or sooner (at most once a
// minute) when a token names a key not seen yet (Cloudflare rotates them).
async function keysFor(team, kid, now) {
  const age = cache.team === team ? now - cache.at : Infinity;
  const known = cache.keys.some((k) => k.kid === kid);
  if (age > KEYS_FOR || (!known && age > 60_000)) {
    cache = { at: now, team, keys: await source(team) };
  }
  return cache.keys;
}

function decodePart(part) {
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(decodePart(part)));
}

export function staffList(env) {
  return String(env.STAFF || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// {email} for a staff member Access let through, or {fail: reason}.
export async function staffFor(request, env, nowMs = Date.now()) {
  const team = env.ACCESS_TEAM_DOMAIN || "";
  const aud = env.ACCESS_AUD || "";
  const staff = staffList(env);
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !/^[0-9a-f]{64}$/.test(aud) || !staff.length) {
    return { fail: "not configured" };
  }
  const token = request.headers.get("cf-access-jwt-assertion") || "";
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 8192) {
    return { fail: "no Access token" };
  }
  let header;
  let claims;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch {
    return { fail: "unreadable token" };
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    return { fail: "unexpected signature type" };
  }
  let keys;
  try {
    keys = await keysFor(team, header.kid, nowMs);
  } catch (e) {
    return { fail: `keys unavailable (${e.message})` };
  }
  const jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) {
    return { fail: "unknown key" };
  }
  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decodePart(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    valid = false;
  }
  if (!valid) {
    return { fail: "bad signature" };
  }
  const now = nowMs / 1000;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(aud)) {
    return { fail: "another application's token" };
  }
  if (claims.iss !== `https://${team}`) {
    return { fail: "another team's token" };
  }
  if (typeof claims.exp !== "number" || claims.exp + SKEW < now) {
    return { fail: "expired" };
  }
  if (typeof claims.nbf === "number" && claims.nbf - SKEW > now) {
    return { fail: "not valid yet" };
  }
  if (claims.type && claims.type !== "app") {
    return { fail: "not a sign-in token" };
  }
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email || !staff.includes(email)) {
    return { fail: "not on the staff list" };
  }
  return { email };
}
