// "Continue with Google" and "Continue with Microsoft" for member login.
//
// GET /oauth/{google|microsoft}/start?next=&to=  sends the browser to the provider.
// GET /oauth/{google|microsoft}/callback          swaps the code for the provider's ID token (server to
//   server, over TLS, so the token is trusted as OpenID Connect allows), takes the verified email, checks it
//   against the member list and sends the browser back to login.html with a session token in the URL
//   fragment (#token=...), which never reaches a server. Non-members get #error=not_member.
//
// Secrets (each provider is on only when both are set):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   Google Cloud > APIs & Services > Credentials > OAuth client (Web)
//   MS_CLIENT_ID, MS_CLIENT_SECRET           Azure > App registrations (personal and work accounts)
// Redirect URI to register: https://elitinerary.com/oauth/google/ and https://elitinerary.com/oauth/microsoft/
// (those pages forward to <worker address>/oauth/{p}/callback).

import { acceptedMembers, issueSessionToken, normEmail, type AuthEnv } from "./auth.ts";

export interface OAuthEnv extends AuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MS_CLIENT_ID?: string;
  MS_CLIENT_SECRET?: string;
  SITE_URL?: string; // where login.html lives, default https://elitinerary.com
}

type Provider = "google" | "microsoft";
const MS_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const STATE_TTL = 10 * 60;

const PROVIDERS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    id: (e: OAuthEnv) => String(e.GOOGLE_CLIENT_ID ?? "").trim(),
    secret: (e: OAuthEnv) => String(e.GOOGLE_CLIENT_SECRET ?? "").trim(),
  },
  microsoft: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    issuers: [] as string[], // per tenant: https://login.microsoftonline.com/{tid}/v2.0
    id: (e: OAuthEnv) => String(e.MS_CLIENT_ID ?? "").trim(),
    secret: (e: OAuthEnv) => String(e.MS_CLIENT_SECRET ?? "").trim(),
  },
};

export function providers(env: OAuthEnv) {
  return {
    google: !!(PROVIDERS.google.id(env) && PROVIDERS.google.secret(env)),
    microsoft: !!(PROVIDERS.microsoft.id(env) && PROVIDERS.microsoft.secret(env)),
  };
}

const enc = new TextEncoder();
function b64url(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string) {
  return atob(s.replace(/-/g, "+").replace(/_/g, "/"));
}
async function sign(env: OAuthEnv, data: string) {
  const secret = `oauth:${env.SESSION_SECRET || env.MEMBERS_KEY}`;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

// Only our own pages and the booking site, never an arbitrary address.
function cleanNext(v: string | null) {
  return v === "planner.html" ? v : "";
}
function cleanTo(v: string | null) {
  return v && v.startsWith("https://book.elitinerary.com/") ? v.slice(0, 1000) : "";
}

function siteBase(env: OAuthEnv) {
  return String(env.SITE_URL || "https://elitinerary.com").replace(/\/$/, "");
}

function siteLogin(env: OAuthEnv, hash: Record<string, string>) {
  const base = siteBase(env);
  const h = new URLSearchParams(Object.entries(hash).filter(([, v]) => v)).toString();
  return `${base}/login.html#${h}`;
}

function redirect(location: string, cookie?: string) {
  const headers: Record<string, string> = { location, "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(null, { status: 302, headers });
}

const COOKIE = "elit_oauth";

export async function handleOAuth(request: Request, env: OAuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/oauth\/(google|microsoft)\/(start|callback)$/);
  if (!m || request.method !== "GET") return null;
  const p = m[1] as Provider;
  const cfg = PROVIDERS[p];
  // The provider sends people back to a small page on our own site, which hands the code on to
  // /oauth/{p}/callback here. That way Google and Microsoft show elitinerary.com, not workers.dev.
  const redirectUri = `${siteBase(env)}/oauth/${p}/`;
  if (!providers(env)[p]) return redirect(siteLogin(env, { error: "unavailable" }));

  if (m[2] === "start") {
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
    const body = b64url(
      enc.encode(
        JSON.stringify({ p, n: nonce, next: cleanNext(url.searchParams.get("next")), to: cleanTo(url.searchParams.get("to")), exp: Math.floor(Date.now() / 1000) + STATE_TTL }),
      ),
    );
    const state = `${body}.${await sign(env, body)}`;
    const auth = new URL(cfg.authorize);
    auth.search = new URLSearchParams({
      client_id: cfg.id(env),
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      prompt: "select_account",
    }).toString();
    return redirect(auth.toString(), `${COOKIE}=${nonce}; Path=/oauth/${p}; Max-Age=${STATE_TTL}; HttpOnly; Secure; SameSite=Lax`);
  }

  // callback
  const clear = `${COOKIE}=; Path=/oauth/${p}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  const fail = (error: string, extra: Record<string, string> = {}) => redirect(siteLogin(env, { error, ...extra }), clear);
  const [body, sig] = String(url.searchParams.get("state") ?? "").split(".");
  if (!body || !sig || sig !== (await sign(env, body))) return fail("failed");
  let st: { p: string; n: string; next: string; to: string; exp: number };
  try {
    st = JSON.parse(fromB64url(body));
  } catch {
    return fail("failed");
  }
  const cookie = (request.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
  if (st.p !== p || st.exp < Date.now() / 1000 || !cookie || cookie !== st.n) return fail("failed");
  const back = { next: st.next, to: st.to };
  if (url.searchParams.get("error")) return fail("cancelled", back);
  const code = url.searchParams.get("code");
  if (!code) return fail("failed", back);

  const f = env.FETCH ?? fetch.bind(globalThis);
  const res = await f(cfg.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      client_id: cfg.id(env),
      client_secret: cfg.secret(env),
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }).toString(),
  });
  const tok: any = await res.json().catch(() => ({}));
  if (!res.ok || typeof tok.id_token !== "string") {
    console.error("oauth token exchange failed", p, res.status, String(tok?.error ?? "").slice(0, 80));
    return fail("failed", back);
  }
  let claims: any;
  try {
    claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(fromB64url(tok.id_token.split(".")[1]), (c) => c.charCodeAt(0))));
  } catch {
    return fail("failed", back);
  }
  const now = Date.now() / 1000;
  const issOk =
    p === "google" ? cfg.issuers.includes(claims.iss) : claims.iss === `https://login.microsoftonline.com/${claims.tid}/v2.0`;
  if (!issOk || claims.aud !== cfg.id(env) || !(claims.exp > now) || claims.nonce !== st.n) {
    console.error("oauth id token rejected", p);
    return fail("failed", back);
  }
  const email = verifiedEmail(p, claims);
  if (!email) return fail("unverified", back);
  if (!(await acceptedMembers(env, true)).has(email)) {
    console.log("oauth sign-in by non-member", p);
    return fail("not_member", back);
  }
  const token = await issueSessionToken(env, email);
  return redirect(siteLogin(env, { token, next: st.next, to: st.to }), clear);
}

// The email address the provider vouches for, or "" if it doesn't.
export function verifiedEmail(p: Provider, c: any): string {
  if (p === "google") return c.email_verified === true || c.email_verified === "true" ? normEmail(c.email) : "";
  // Microsoft: personal accounts are verified by Microsoft. Work accounts only when the tenant marks the
  // domain as verified (optional claim xms_edov), so nobody can claim an address they don't own.
  const email = normEmail(c.email);
  if (!email) return "";
  if (c.tid === MS_CONSUMER_TENANT) return email;
  return c.xms_edov === true || c.xms_edov === "true" || c.xms_edov === 1 || c.xms_edov === "1" ? email : "";
}
