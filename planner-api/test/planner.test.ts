// End-to-end tests of the Worker with Claude, liteAPI and the members service mocked at the fetch level.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { _resetMemberCache } from "../src/auth.ts";
import { webhookToken } from "../src/bounces.ts";
import { makeEnv, msg, script, readEvents, newCalls } from "./fixtures.ts";

const ORIGIN = "https://elitinerary.com";

beforeEach(() => _resetMemberCache());

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://planner.example" + path, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function signIn(env: any, calls: any, email = "sophie@example.com") {
  const start = await worker.fetch(post("/auth/start", { email }), env);
  assert.equal(start.status, 200);
  const sent = [...calls.codes].reverse().find((c: any) => c.email === email);
  assert.ok(sent, "a code was emailed");
  const verify = await worker.fetch(post("/auth/verify", { email: email.toUpperCase(), code: sent.code }), env);
  assert.equal(verify.status, 200);
  return (await verify.json()).token as string;
}

test("accepted member signs in and plans a trip with live prices and booking links", async () => {
  const calls = newCalls();
  const env = makeEnv(script, calls);
  const token = await signIn(env, calls);

  const res = await worker.fetch(
    post("/plan", { request: "12 days Costa Rica and Nicaragua, 5-star boutique resorts, from 29 Dec", adults: 2 }, { Authorization: `Bearer ${token}` }),
    env,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const events = await readEvents(res);
  const plan = events.find((e) => e.type === "plan")?.plan;
  assert.ok(plan, JSON.stringify(events));
  assert.ok(events.some((e) => e.type === "status" && /Checking live rates/.test(e.text)));

  const [a, b] = plan.routes;
  assert.equal(a.recommended, true);
  assert.ok(a.stays.every((s: any) => s.verified), "route A prices all match live rates");
  assert.equal(a.nights, 12);
  assert.equal(a.total, 2469 + 4078 + 9104 + 1184 + 4043);
  assert.equal(b.stays[3].refundable, true);
  assert.equal(
    a.stays[0].link,
    "https://book.elitinerary.com/hotels/lp547d6?checkin=2026-12-29&checkout=2027-01-01&rooms=1&adults=2&occupancies=W3sicm9vbXMiOjEsImFkdWx0cyI6MiwiY2hpbGRyZW4iOltdfV0%3D&currency=USD&language=en",
  );

  // Claude API requests: model, fallbacks, effort, and assistant turns passed back unchanged.
  const first = calls.anthropic[0].body;
  assert.equal(first.model, "claude-opus-5-5");
  assert.equal(first.fallbacks, "default");
  assert.equal(first.output_config.effort, "medium");
  const second = calls.anthropic[1].body;
  assert.equal(second.messages[1].content[0].type, "thinking");
  assert.deepEqual(second.messages[2].content.map((r: any) => r.tool_use_id), ["tu1", "tu2"]);

  // liteAPI: search only
  assert.ok(calls.lite.every((c) => /\/data\/hotels|\/hotels\/rates/.test(c.url)));
});

test("prices the model did not see live are flagged", async () => {
  const calls = newCalls();
  const s = [
    msg([{ type: "tool_use", id: "a", name: "check_rates", input: { hotel_ids: ["lp547d6"], checkin: "2026-12-29", checkout: "2027-01-01" } }]),
    msg([
      {
        type: "tool_use",
        id: "b",
        name: "present_plan",
        input: {
          title: "t",
          summary: "s",
          routes: [
            {
              name: "R",
              stays: [
                { hotel_id: "lp547d6", hotel_name: "Jicaro", checkin: "2026-12-29", checkout: "2027-01-01", room: "Casita", price: 2469 },
                { hotel_id: "lp34fda", hotel_name: "Four Seasons", checkin: "2027-01-01", checkout: "2027-01-03", room: "Suite", price: 1000 },
              ],
            },
          ],
        },
      },
    ]),
  ];
  const env = makeEnv(s, calls);
  const token = await signIn(env, calls);
  const events = await readEvents(await worker.fetch(post("/plan", { request: "Nicaragua" }, { Authorization: `Bearer ${token}` }), env));
  const stays = events.find((e) => e.type === "plan").plan.routes[0].stays;
  assert.equal(stays[0].verified, true);
  assert.equal(stays[1].verified, false);
});

test("non-members get the same answer but no code, and can't plan", async () => {
  const calls = newCalls();
  const env = makeEnv([], calls);
  const start = await worker.fetch(post("/auth/start", { email: "stranger@example.com" }), env);
  assert.equal(start.status, 200);
  assert.match((await start.json()).message, /If this email belongs to a member/);
  assert.equal(calls.codes.length, 0);

  const noToken = await worker.fetch(post("/plan", { request: "A week in Bali" }), env);
  assert.equal(noToken.status, 401);
  const forged = await worker.fetch(post("/plan", { request: "A week in Bali" }, { Authorization: "Bearer eyJlIjoieEB5LnoiLCJleHAiOjk5OTk5OTk5OTl9.forged" }), env);
  assert.equal(forged.status, 401);
  assert.equal(calls.anthropic.length, 0);
});

test("wrong codes are limited and a removed member loses access", async () => {
  const calls = newCalls();
  const members = ["sophie@example.com"];
  const env = makeEnv([], calls, members);
  await worker.fetch(post("/auth/start", { email: "sophie@example.com" }), env);
  const real = calls.codes[0].code;
  const wrong = real === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) {
    const r = await worker.fetch(post("/auth/verify", { email: "sophie@example.com", code: wrong }), env);
    assert.equal(r.status, 401);
  }
  const late = await worker.fetch(post("/auth/verify", { email: "sophie@example.com", code: real }), env);
  assert.equal(late.status, 401, "code is burned after 5 wrong tries");

  // Sign in properly, then remove the member from the sheet.
  await env.KV.delete("sent:sophie@example.com");
  const token = await signIn(env, calls);
  members.pop();
  _resetMemberCache();
  const res = await worker.fetch(post("/plan", { request: "Two nights in Paris" }, { Authorization: `Bearer ${token}` }), env);
  assert.equal(res.status, 401);
});

test("foreign origins are refused", async () => {
  const calls = newCalls();
  const env = makeEnv([], calls);
  const r = await worker.fetch(
    new Request("https://planner.example/auth/start", { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" }),
    env,
  );
  assert.equal(r.status, 403);
  assert.equal(calls.members.length, 0);
});

test("refuses past check-in dates inside the tool", async () => {
  const calls = newCalls();
  const s = [
    msg([{ type: "tool_use", id: "a", name: "check_rates", input: { hotel_ids: ["x"], checkin: "2020-01-01", checkout: "2020-01-03" } }]),
    msg([{ type: "tool_use", id: "b", name: "present_plan", input: { title: "t", summary: "s", routes: [] } }]),
  ];
  const env = makeEnv(s, calls);
  const token = await signIn(env, calls);
  const events = await readEvents(await worker.fetch(post("/plan", { request: "Two nights in Paris" }, { Authorization: `Bearer ${token}` }), env));
  assert.ok(events.find((e) => e.type === "plan"));
  const result = calls.anthropic[1].body.messages[2].content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /in the past/);
  assert.equal(calls.lite.length, 0);
});

test("member gets a one-time portal login link; signatures follow the portal's SSO and site-password rules", async () => {
  const { createHmac } = await import("node:crypto");
  const calls = newCalls();
  const env = makeEnv(script, calls);
  const token = await signIn(env, calls, "rick@example.com");

  const res = await worker.fetch(
    post("/portal", { to: "https://book.elitinerary.com/hotels/lp547d6?checkin=2026-12-29" }, { Authorization: `Bearer ${token}` }),
    env,
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, "https://book.elitinerary.com/auth/magic-login?token=ONE-TIME");

  const { body, key } = calls.sso[0];
  assert.equal(key, "lite-test");
  assert.equal(body.email, "rick@example.com");
  assert.equal(body.firstName, "Rick");
  const want = createHmac("sha256", "lite-test").update(`rick@example.com:${body.timestamp}:${body.externalUserId}`).digest("hex");
  assert.equal(body.signature, want);
  assert.ok(Math.abs(body.timestamp - Date.now() / 1000) < 5);

  const dest = new URL(body.redirectUrl);
  assert.equal(dest.origin + dest.pathname, "https://book.elitinerary.com/hotels/lp547d6");
  assert.equal(dest.searchParams.get("checkin"), "2026-12-29");
  const id = dest.searchParams.get("id")!;
  assert.equal(dest.searchParams.get("sig"), createHmac("sha256", "lite-test").update(id).digest("hex"));

  // Other sites are never used as the destination.
  await worker.fetch(post("/portal", { to: "https://evil.example/x" }, { Authorization: `Bearer ${token}` }), env);
  assert.equal(new URL(calls.sso[1].body.redirectUrl).origin, "https://book.elitinerary.com");
});

test("portal login needs a member session", async () => {
  const calls = newCalls();
  const env = makeEnv(script, calls);
  const res = await worker.fetch(post("/portal", {}), env);
  assert.equal(res.status, 401);
  assert.equal(calls.sso.length, 0);
});

test("sign-in codes go through Brevo when a key is set, and fall back to the script if Brevo fails", async () => {
  const calls = newCalls();
  const env = { ...makeEnv(script, calls), BREVO_API_KEY: "brevo-test" };
  const token = await signIn(env, calls, "rick@example.com");
  assert.ok(token);
  assert.equal(calls.brevo.length, 1);
  const b = calls.brevo[0].body;
  assert.equal(b.sender.email, "members@elitinerary.com");
  assert.equal(b.sender.name, "Elitinerary");
  assert.deepEqual(b.to, [{ email: "rick@example.com" }]);
  assert.ok(!calls.members.some((m: any) => m.action === "sendCode"), "script not used");

  // Non-members get nothing from either.
  await worker.fetch(post("/auth/start", { email: "stranger@example.com" }), env);
  assert.equal(calls.brevo.length, 1);

  // Wrong Brevo key: the script sends the code instead.
  const calls2 = newCalls();
  const env2 = { ...makeEnv(script, calls2), BREVO_API_KEY: "wrong" };
  assert.ok(await signIn(env2, calls2, "sophie@example.com"));
  assert.equal(calls2.brevo.length, 1);
  assert.ok(calls2.members.some((m: any) => m.action === "sendCode"));
});

test("Brevo bounce events flag the address in the sheet and stop codes to it", async () => {
  const calls = newCalls();
  const env = makeEnv(script, calls, ["sophie@example.com", "rick@example.com"]);
  const token = await webhookToken(env);
  assert.equal(token.length, 32);
  const hook = (t: string, body: unknown) =>
    worker.fetch(
      new Request(`https://planner.example/brevo/events?token=${t}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
    );

  // Wrong token: refused, nothing marked.
  assert.equal((await hook("nope", { event: "hard_bounce", email: "sophie@example.com" })).status, 401);
  assert.ok(!calls.members.some((m: any) => m.action === "bounce"));

  // Opens and deliveries are ignored; a hard bounce is passed to the sheet.
  const ok = await hook(token, [
    { event: "delivered", email: "rick@example.com" },
    { event: "hard_bounce", email: "Sophie@Example.com ", reason: "550 no such user" },
  ]);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).flagged, 1);
  const marks = calls.members.filter((m: any) => m.action === "bounce");
  assert.deepEqual(
    marks.map((m: any) => [m.email, m.event]),
    [["sophie@example.com", "hard_bounce"]],
  );

  // Sophie is off the list now, so no new code goes out; Rick still gets one.
  const before = calls.codes.length;
  await worker.fetch(post("/auth/start", { email: "sophie@example.com" }), env);
  assert.equal(calls.codes.length, before);
  assert.ok(await signIn(env, calls, "rick@example.com"));

  // If the sheet can't be reached, a flag in KV stops codes anyway.
  calls.failBounce = true;
  assert.equal((await hook(token, { event: "invalid_email", email: "rick@example.com" })).status, 200);
  await env.KV.delete("sent:rick@example.com"); // past the one-code-a-minute limit
  const n = calls.codes.length;
  await worker.fetch(post("/auth/start", { email: "rick@example.com" }), env);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.codes.length, n);
});
