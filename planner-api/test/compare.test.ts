// Savings calculator: liteAPI places + rates and SerpApi Google Hotels mocked at the fetch level.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { _resetMemberCache } from "../src/auth.ts";
import { similarity, parseInput } from "../src/compare.ts";
import { makeEnv, newCalls, script, compareFetch } from "./fixtures.ts";

const ORIGIN = "https://elitinerary.com";
beforeEach(() => _resetMemberCache());

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://planner.example" + path, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json", "CF-Connecting-IP": "203.0.113.9", ...headers },
    body: JSON.stringify(body),
  });
}

function env(extra: Record<string, unknown> = {}) {
  const calls = newCalls();
  const e = makeEnv(script, calls);
  const log: string[] = [];
  e.FETCH = compareFetch(e.FETCH, log);
  return { env: { ...e, SERPAPI_KEY: "serp-test", COMPARE_CURRENCY: "EUR", ...extra }, calls, log };
}

const IN = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
const OUT = new Date(Date.now() + 32 * 86400000).toISOString().slice(0, 10);
const AMS = { placeId: "ChIJ_sofitel_grand", name: "Sofitel Legend The Grand Amsterdam", address: "Oudezijds Voorburgwal 197, 1012 EX Amsterdam, Netherlands" };

test("hotel picker lists hotels from liteAPI places", async () => {
  const { env: e, log } = env();
  const r = await worker.fetch(post("/compare/hotels", { q: "sofitel grand amsterdam" }), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.hotels[0].placeId, AMS.placeId);
  assert.equal(j.hotels[0].name, AMS.name);
  assert.match(log[0], /data\/places\?textQuery=sofitel\+grand\+amsterdam&type=hotel/);
  // second lookup comes from the cache
  await worker.fetch(post("/compare/hotels", { q: "Sofitel grand  Amsterdam" }), e);
  assert.equal(log.length, 1);
});

test("visitor sees Booking.com, hotel website and the saving, but not the member price", async () => {
  const { env: e, log } = env();
  const r = await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT, adults: 2 }), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.nights, 2);
  assert.equal(j.currency, "EUR");
  assert.deepEqual(j.booking, { total: 812, source: "Booking.com", link: "https://www.google.com/travel/clk?booking" });
  assert.deepEqual(j.direct, { total: 790, source: "Sofitel Legend The Grand Amsterdam", link: "https://www.google.com/travel/clk?official" });
  assert.equal(j.member.total, undefined, "exact member price stays hidden");
  assert.equal(j.member.available, true);
  assert.equal(j.memberLocked, true);
  // member all-in = 690 + 18 city tax paid at the hotel = 708; cheapest other = 790 (hotel website)
  assert.deepEqual(j.saving, { amount: 82, pct: 10.4, vs: "Sofitel Legend The Grand Amsterdam" });

  const serp = log.filter((u) => u.includes("serpapi.com"));
  assert.equal(serp.length, 2, "search, then the matching property");
  assert.match(serp[1], /property_token=tok_grand/);
  assert.match(serp[0], /currency=EUR/);
  assert.equal(log.filter((u) => u.includes("/hotels/rates")).length, 1, "the name-narrowed search was enough");

  // Cached for an hour: no new supplier calls
  const before = log.length;
  await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT, adults: 2 }), e);
  assert.equal(log.length, before);
});

test("signed-in member sees the exact price, room and booking link", async () => {
  const { env: e, calls } = env();
  await worker.fetch(post("/auth/start", { email: "sophie@example.com" }), e);
  const code = calls.codes.at(-1)!.code;
  const token = (await (await worker.fetch(post("/auth/verify", { email: "sophie@example.com", code }), e)).json()).token;
  const j = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }, { Authorization: `Bearer ${token}` }), e)).json();
  assert.equal(j.signedIn, true);
  assert.equal(j.memberLocked, false);
  assert.equal(j.member.total, 708);
  assert.equal(j.member.room, "Superior King");
  assert.equal(j.member.refundable, true);
  assert.match(j.member.link, /^https:\/\/book\.elitinerary\.com\/hotels\/lpGRAND\?checkin=/);
  assert.match(j.member.link, /currency=EUR/);
});

test("members-only mode hides the saving from visitors; public mode shows the price", async () => {
  const a = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), env({ COMPARE_MEMBER_PRICE: "members" }).env)).json();
  assert.equal(a.saving, null);
  assert.equal(a.memberLocked, true);
  const b = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), env({ COMPARE_MEMBER_PRICE: "public" }).env)).json();
  assert.equal(b.member.total, 708);
  assert.equal(b.memberLocked, false);
});

test("without a SerpApi key the member price still works", async () => {
  const { env: e, log } = env({ SERPAPI_KEY: undefined, COMPARE_MEMBER_PRICE: "public" });
  const j = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), e)).json();
  assert.equal(j.booking, null);
  assert.equal(j.direct, null);
  assert.equal(j.member.total, 708);
  assert.equal(j.saving, null);
  assert.ok(!log.some((u) => u.includes("serpapi")));
});

test("debug shows what each supplier returned", async () => {
  const { env: e } = env();
  const j = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT, debug: true }), e)).json();
  assert.ok(j.trace.some((t: string) => /^google: list of 2, picked Sofitel/.test(t)), j.trace.join("\n"));
  assert.ok(j.trace.some((t: string) => /Booking\.com 812/.test(t)));
  assert.ok(j.trace.some((t: string) => /^liteAPI by name: 200, 2 hotels: Hotel Estherea \| Sofitel/.test(t)));
  const plain = await (await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), e)).json();
  assert.equal(plain.trace, undefined);
});

test("input checks and the daily limit", async () => {
  const { env: e } = env({ COMPARE_DAILY_LIMIT: "2" });
  const bad = await worker.fetch(post("/compare", { ...AMS, checkin: OUT, checkout: IN }), e);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /after check-in/);
  assert.equal(parseInput({ ...AMS, checkin: "2020-01-01", checkout: "2020-01-03" }), "Check-in can't be in the past");
  assert.equal((await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), e)).status, 200);
  assert.equal((await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), e)).status, 200);
  assert.equal((await worker.fetch(post("/compare", { ...AMS, checkin: IN, checkout: OUT }), e)).status, 429);
  const foreign = await worker.fetch(
    new Request("https://planner.example/compare", { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" }),
    e,
  );
  assert.equal(foreign.status, 403);
});

test("name matching ignores filler words and accents", () => {
  assert.ok(similarity("Sofitel Legend The Grand Amsterdam", "Sofitel Legend The Grand Amsterdam Hotel") === 1);
  assert.ok(similarity("Hôtel Plaza Athénée", "Hotel Plaza Athenee Paris") === 1);
  assert.ok(similarity("Sofitel Legend The Grand Amsterdam", "Hotel Estherea") === 0);
});
