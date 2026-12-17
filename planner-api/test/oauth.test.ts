// "Continue with Google / Microsoft": start, callback, member check and the hand-off back to login.html.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { _resetMemberCache, memberFromToken } from "../src/auth.ts";
import { makeEnv, script, newCalls } from "./fixtures.ts";

beforeEach(() => _resetMemberCache());

const W = "https://planner.example";
function setup(extra: Record<string, string> = {}) {
  const calls = newCalls();
  const env: any = {
    ...makeEnv(script, calls),
    GOOGLE_CLIENT_ID: "g-id",
    GOOGLE_CLIENT_SECRET: "g-secret",
    MS_CLIENT_ID: "m-id",
    MS_CLIENT_SECRET: "m-secret",
    ...extra,
  };
  return { calls, env };
}

async function start(env: any, p: string, q = "next=planner.html&to=https://evil.example/") {
  const res = await worker.fetch(new Request(`${W}/oauth/${p}/start?${q}`), env);
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get("location")!);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  return { loc, cookie, state: loc.searchParams.get("state")!, nonce: loc.searchParams.get("nonce")! };
}

async function callback(env: any, p: string, state: string, cookie: string, code = "GOOD-CODE") {
  const res = await worker.fetch(
    new Request(`${W}/oauth/${p}/callback?code=${code}&state=${encodeURIComponent(state)}`, { headers: { cookie } }),
    env,
  );
  assert.equal(res.status, 302);
  const loc = res.headers.get("location")!;
  assert.ok(loc.startsWith("https://elitinerary.com/login.html#"), loc);
  return new URLSearchParams(loc.split("#")[1]);
}

test("providers are listed only when configured", async () => {
  const { env } = setup({ MS_CLIENT_SECRET: "" });
  const r = await worker.fetch(new Request(`${W}/auth/providers`, { headers: { Origin: "https://elitinerary.com" } }), env);
  assert.deepEqual(await r.json(), { google: true, microsoft: false });
});

test("a member signs in with Google and lands back on the login page with a session", async () => {
  const { env, calls } = setup();
  const s = await start(env, "google");
  assert.equal(s.loc.origin + s.loc.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(s.loc.searchParams.get("client_id"), "g-id");
  assert.equal(s.loc.searchParams.get("redirect_uri"), "https://elitinerary.com/oauth/google/");
  calls.idClaims = { iss: "https://accounts.google.com", aud: "g-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "Sophie@Example.com", email_verified: true };
  const back = await callback(env, "google", s.state, s.cookie);
  assert.equal(back.get("next"), "planner.html");
  assert.equal(back.get("to"), null, "foreign destinations are dropped");
  assert.equal(await memberFromToken(env, "Bearer " + back.get("token")), "sophie@example.com");
  assert.equal(calls.oauth![0].form.client_secret, "g-secret");
});

test("non-members, unverified emails and forged requests get no session", async () => {
  const { env, calls } = setup();
  let s = await start(env, "google");
  calls.idClaims = { iss: "https://accounts.google.com", aud: "g-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "stranger@example.com", email_verified: true };
  let back = await callback(env, "google", s.state, s.cookie);
  assert.equal(back.get("error"), "not_member");
  assert.equal(back.get("token"), null);

  s = await start(env, "google");
  calls.idClaims = { iss: "https://accounts.google.com", aud: "g-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "sophie@example.com", email_verified: false };
  assert.equal((await callback(env, "google", s.state, s.cookie)).get("error"), "unverified");

  // Wrong audience (a token meant for another app).
  s = await start(env, "google");
  calls.idClaims = { iss: "https://accounts.google.com", aud: "other", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "sophie@example.com", email_verified: true };
  assert.equal((await callback(env, "google", s.state, s.cookie)).get("error"), "failed");

  // Callback without the browser cookie from /start (login CSRF), or with a tampered state.
  s = await start(env, "google");
  calls.idClaims = { iss: "https://accounts.google.com", aud: "g-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "sophie@example.com", email_verified: true };
  assert.equal((await callback(env, "google", s.state, "elit_oauth=someone-else")).get("error"), "failed");
  assert.equal((await callback(env, "google", s.state.replace(/.$/, "x"), s.cookie)).get("error"), "failed");
});

test("Microsoft: personal accounts work; work accounts need a verified domain", async () => {
  const { env, calls } = setup();
  const tid = "9188040d-6c67-4c5b-b112-36a304b66dad";
  let s = await start(env, "microsoft", "");
  assert.equal(s.loc.origin, "https://login.microsoftonline.com");
  calls.idClaims = { iss: `https://login.microsoftonline.com/${tid}/v2.0`, tid, aud: "m-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "rick@example.com" };
  let back = await callback(env, "microsoft", s.state, s.cookie);
  assert.equal(await memberFromToken(env, "Bearer " + back.get("token")), "rick@example.com");

  const work = "11111111-2222-3333-4444-555555555555";
  s = await start(env, "microsoft", "");
  calls.idClaims = { iss: `https://login.microsoftonline.com/${work}/v2.0`, tid: work, aud: "m-id", exp: Date.now() / 1000 + 300, nonce: s.nonce, email: "rick@example.com" };
  assert.equal((await callback(env, "microsoft", s.state, s.cookie)).get("error"), "unverified");

  s = await start(env, "microsoft", "");
  calls.idClaims = { ...calls.idClaims, nonce: s.nonce, xms_edov: true };
  back = await callback(env, "microsoft", s.state, s.cookie);
  assert.ok(back.get("token"));
});

test("an unconfigured provider sends people back to the email code", async () => {
  const { env } = setup({ GOOGLE_CLIENT_ID: "" });
  const res = await worker.fetch(new Request(`${W}/oauth/google/start`), env);
  assert.match(res.headers.get("location")!, /login\.html#error=unavailable$/);
});
