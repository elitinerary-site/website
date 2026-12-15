// End-to-end test of the Worker with the Claude API and liteAPI mocked at the fetch level.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { makeEnv, msg, script, readEvents } from "./fixtures.ts";

const ORIGIN = "https://elitinerary.com";

test("plans a trip end to end with live prices and booking links", async () => {
  const calls = { anthropic: [] as any[], lite: [] as any[] };
  const env = makeEnv(script, calls);
  const res = await worker.fetch(
    new Request("https://planner.example/plan", {
      method: "POST",
      headers: { Origin: ORIGIN, "X-Member-Code": "abcdef123456", "content-type": "application/json" },
      body: JSON.stringify({ request: "12 days Costa Rica and Nicaragua, 5-star boutique, from 29 Dec", adults: 2 }),
    }),
    env,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const events = await readEvents(res);
  const statuses = events.filter((e) => e.type === "status").map((e) => e.text);
  assert.ok(statuses.some((s) => s.includes("Checking live rates")), statuses.join("|"));
  const plan = events.find((e) => e.type === "plan")?.plan;
  assert.ok(plan, JSON.stringify(events));

  const [jicaro, nayara, nekajui] = plan.routes[0].stays;
  assert.equal(jicaro.verified, true);
  assert.equal(jicaro.refundable, true);
  assert.equal(jicaro.nights, 3);
  assert.equal(nayara.verified, true);
  assert.equal(nayara.payAtHotel, 1184);
  assert.equal(nekajui.verified, false, "invented price must not be marked verified");
  assert.equal(plan.routes[0].total, 2469 + 9104 + 1184 + 5000);
  assert.equal(
    jicaro.link,
    "https://book.elitinerary.com/hotels/lp547d6?checkin=2027-12-29&checkout=2028-01-01&rooms=1&adults=2&occupancies=W3sicm9vbXMiOjEsImFkdWx0cyI6MiwiY2hpbGRyZW4iOltdfV0%3D&currency=USD&language=en",
  );

  // Claude API requests: model, fallbacks, effort, and the assistant turn passed back unchanged.
  assert.equal(calls.anthropic.length, 3);
  const first = calls.anthropic[0].body;
  assert.equal(first.model, "claude-opus-5-5");
  assert.equal(first.fallbacks, "default");
  assert.equal(first.output_config.effort, "medium");
  const second = calls.anthropic[1].body;
  assert.equal(second.messages[1].content[0].type, "thinking");
  const toolResults = second.messages[2].content;
  assert.deepEqual(toolResults.map((r: any) => r.tool_use_id), ["tu1", "tu2"]);

  // liteAPI: search only, never prebook/book
  assert.ok(calls.lite.every((c) => /\/data\/hotels|\/hotels\/rates/.test(c.url)));
  const rateCall = calls.lite.find((c) => c.url.includes("/hotels/rates"));
  assert.deepEqual(rateCall.body.occupancies, [{ adults: 2, children: [] }]);
});

test("rejects unknown member codes and foreign origins", async () => {
  const calls = { anthropic: [] as any[], lite: [] as any[] };
  const env = makeEnv([], calls);
  const bad = await worker.fetch(
    new Request("https://planner.example/plan", {
      method: "POST",
      headers: { Origin: ORIGIN, "X-Member-Code": "wrong-code-123" },
      body: JSON.stringify({ request: "A week in Bali" }),
    }),
    env,
  );
  assert.equal(bad.status, 401);
  const foreign = await worker.fetch(
    new Request("https://planner.example/plan", {
      method: "POST",
      headers: { Origin: "https://evil.example", "X-Member-Code": "abcdef123456" },
      body: JSON.stringify({ request: "A week in Bali" }),
    }),
    env,
  );
  assert.equal(foreign.status, 403);
  assert.equal(calls.anthropic.length, 0);
});

test("refuses past check-in dates inside the tool", async () => {
  const calls = { anthropic: [] as any[], lite: [] as any[] };
  const s = [
    msg([{ type: "tool_use", id: "a", name: "check_rates", input: { hotel_ids: ["x"], checkin: "2020-01-01", checkout: "2020-01-03" } }]),
    msg([{ type: "tool_use", id: "b", name: "present_plan", input: { title: "t", summary: "s", routes: [] } }]),
  ];
  const env = makeEnv(s, calls);
  const res = await worker.fetch(
    new Request("https://planner.example/plan", {
      method: "POST",
      headers: { Origin: ORIGIN, "X-Member-Code": "zyxwvu987654" },
      body: JSON.stringify({ request: "Two nights in Paris" }),
    }),
    env,
  );
  const events = await readEvents(res);
  assert.ok(events.find((e) => e.type === "plan"));
  const result = calls.anthropic[1].body.messages[2].content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /in the past/);
  assert.equal(calls.lite.length, 0);
});
