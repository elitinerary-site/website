// Shared mocks: a scripted Claude conversation, a fake liteAPI, a fake members service
// (the Apps Script web app) and an in-memory KV.

type Hotel = { id: string; name: string; city: string; country: string; stars: number; rating: number };

const HOTELS: Hotel[] = [
  { id: "lp547d6", name: "Jicaro Island Lodge", city: "Granada", country: "ni", stars: 5, rating: 10 },
  { id: "lp6574d538", name: "Casa Chameleon Las Catalinas", city: "Guanacaste", country: "cr", stars: 5, rating: 9.3 },
  { id: "lp85bdbd", name: "Nayara Springs", city: "Arenal", country: "cr", stars: 5, rating: 9.9 },
  { id: "lp34fda", name: "Four Seasons Peninsula Papagayo", city: "Papagayo", country: "cr", stars: 5, rating: 9.4 },
  { id: "lp65863f1b", name: "Nekajui, a Ritz-Carlton Reserve", city: "Papagayo", country: "cr", stars: 5, rating: 10 },
  { id: "lp3a2e3", name: "Arenas del Mar", city: "Manuel Antonio", country: "cr", stars: 5, rating: 9.7 },
  { id: "lp65555663", name: "Rancho Santana", city: "Tola", country: "ni", stars: 5, rating: 9.9 },
];

// Live rates by hotel and check-in: [total, refundable, payAtHotel, room, board]
const RATES: Record<string, [number, boolean, number, string, string]> = {
  "lp547d6|2026-12-29": [2469, false, 0, "Casita", "Breakfast Included"],
  "lp6574d538|2027-01-01": [4078, false, 0, "Ocean Villa with private plunge pool", "Breakfast Included"],
  "lp85bdbd|2027-01-04": [9104, false, 1184, "Springs Villa with hot-spring plunge pool", "Breakfast Included"],
  "lp34fda|2027-01-08": [4043, false, 0, "Terraza Room, king", "Room Only"],
  "lp3a2e3|2026-12-29": [5315, false, 0, "Ocean View Superior", "Breakfast Included"],
  "lp85bdbd|2027-01-01": [8771, false, 1140, "Springs Villa", "Breakfast Included"],
  "lp6574d538|2027-01-04": [4764, false, 0, "Ocean Villa with plunge pool", "Breakfast Included"],
  "lp65555663|2027-01-08": [1509, true, 0, "Honeymoon Suite (Pacific)", "Breakfast Included"],
};

function rateFor(hotelId: string, checkin: string) {
  const r = RATES[`${hotelId}|${checkin}`];
  if (!r) return null;
  const [total, refundable, atHotel, room, board] = r;
  return {
    hotelId,
    roomTypes: [
      {
        offerId: "o1",
        offerRetailRate: { amount: total, currency: "USD" },
        rates: [
          {
            name: room,
            boardName: board,
            retailRate: {
              total: [{ amount: total, currency: "USD" }],
              taxesAndFees: atHotel ? [{ included: false, amount: atHotel, currency: "USD" }] : [],
            },
            cancellationPolicies: { refundableTag: refundable ? "RFN" : "NRFN" },
          },
        ],
      },
    ],
  };
}

export function msg(content: any[], stop = "tool_use") {
  return {
    id: "msg_" + Math.random().toString(36).slice(2),
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason: stop,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

const stay = (hotel_id: string, checkin: string, checkout: string, price: number, room: string, location: string) => ({
  hotel_id,
  hotel_name: HOTELS.find((h) => h.id === hotel_id)!.name,
  location,
  checkin,
  checkout,
  room,
  price,
});

export const script = [
  msg([
    { type: "thinking", thinking: "", signature: "sig1" },
    { type: "tool_use", id: "tu1", name: "find_hotels", input: { country_code: "CR", star_rating: [5], ai_search: "5-star boutique resort" } },
    { type: "tool_use", id: "tu2", name: "find_hotels", input: { country_code: "NI", star_rating: [5], ai_search: "5-star boutique resort" } },
  ]),
  msg([
    { type: "tool_use", id: "tu3", name: "check_rates", input: { hotel_ids: ["lp547d6", "lp65863f1b", "lp3a2e3"], checkin: "2026-12-29", checkout: "2027-01-01" } },
    { type: "tool_use", id: "tu4", name: "check_rates", input: { hotel_ids: ["lp6574d538", "lp85bdbd"], checkin: "2027-01-01", checkout: "2027-01-04" } },
    { type: "tool_use", id: "tu5", name: "check_rates", input: { hotel_ids: ["lp85bdbd", "lp6574d538"], checkin: "2027-01-04", checkout: "2027-01-08" } },
    { type: "tool_use", id: "tu6", name: "check_rates", input: { hotel_ids: ["lp34fda", "lp65555663"], checkin: "2027-01-08", checkout: "2027-01-10" } },
  ]),
  msg([
    {
      type: "tool_use",
      id: "tu7",
      name: "present_plan",
      input: {
        title: "Costa Rica & Nicaragua: 12 nights of 5-star boutique, 29 Dec – 10 Jan",
        summary:
          "New Year at the top end is almost sold out: in Costa Rica only Nekajui had a room for 29 Dec, at about $7,000 a night. Route A starts on Lake Nicaragua instead and is the one I'd pick: about $21k, transfers flow one way, and it still includes Nayara Springs and the Four Seasons.",
        routes: [
          {
            name: "Route A: Nicaragua first",
            recommended: true,
            why: "The smoothest one-way route, ending at the Four Seasons.",
            arrive: "Managua (MGA)",
            depart: "Liberia (LIR)",
            stays: [
              stay("lp547d6", "2026-12-29", "2027-01-01", 2469, "Casita", "Isletas de Granada, NI"),
              stay("lp6574d538", "2027-01-01", "2027-01-04", 4078, "Ocean Villa with private plunge pool", "Las Catalinas, CR"),
              stay("lp85bdbd", "2027-01-04", "2027-01-08", 9104, "Springs Villa with hot-spring plunge pool", "Arenal, CR"),
              stay("lp34fda", "2027-01-08", "2027-01-10", 4043, "Terraza Room, king", "Papagayo, CR"),
            ],
            transfers: [
              "29 Dec: fly into Managua, 1 hour by car to Granada, then the lodge's boat (20 min).",
              "1 Jan: Granada to Las Catalinas, about 4 hours with the Peñas Blancas border.",
              "4 Jan: Las Catalinas to Arenal, about 3 hours, or a 30-minute charter.",
              "8 Jan: Arenal to Papagayo, about 3 hours past Lake Arenal.",
              "10 Jan: 30 minutes to Liberia airport.",
            ],
          },
          {
            name: "Route B: beach and volcano",
            why: "Beach-heavy with short drives; ends on the Nicaraguan coast.",
            arrive: "San José (SJO)",
            depart: "Managua (MGA)",
            stays: [
              stay("lp3a2e3", "2026-12-29", "2027-01-01", 5315, "Ocean View Superior", "Manuel Antonio, CR"),
              stay("lp85bdbd", "2027-01-01", "2027-01-04", 8771, "Springs Villa", "Arenal, CR"),
              stay("lp6574d538", "2027-01-04", "2027-01-08", 4764, "Ocean Villa with plunge pool", "Las Catalinas, CR"),
              stay("lp65555663", "2027-01-08", "2027-01-10", 1509, "Honeymoon Suite (Pacific)", "Tola, NI"),
            ],
            transfers: [
              "29 Dec: SJO to Manuel Antonio, 2.5 to 3 hours, or a 25-minute flight to Quepos.",
              "1 Jan: Manuel Antonio to Arenal, about 4.5 hours.",
              "4 Jan: Arenal to Las Catalinas, about 3 hours.",
              "8 Jan: Las Catalinas to Rancho Santana, about 3.5 hours with the border.",
            ],
          },
        ],
        sold_out: ["Mukul, Morgan's Rock and Nayara Tented Camp: full for every window", "Four Seasons Papagayo: full until 4 Jan"],
        notes: [
          "Almost every rate this close to New Year is non-refundable.",
          "Flights are not included. Managua and Liberia both connect through Miami, Houston and Panama City.",
        ],
      },
    },
  ]),
];

export class MemoryKV {
  map = new Map<string, string>();
  async get(k: string) {
    return this.map.get(k) ?? null;
  }
  async put(k: string, v: string) {
    this.map.set(k, v);
  }
  async delete(k: string) {
    this.map.delete(k);
  }
}

export interface Calls {
  anthropic: any[];
  lite: any[];
  members: any[];
  codes: { email: string; code: string }[];
  sso: any[];
  idClaims?: any; // what the Google / Microsoft token endpoint puts in the ID token
  oauth?: any[];
}

export function newCalls(): Calls {
  return { anthropic: [], lite: [], members: [], codes: [], sso: [] };
}

export const MEMBERS_URL = "https://script.google.com/macros/s/TEST/exec";

export function makeEnv(scriptIn: any[], calls: Calls, members: string[] = ["sophie@example.com", "rick@example.com"]) {
  let turn = 0;
  const FETCH = (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    if (url.includes("api.anthropic.com")) {
      calls.anthropic.push({ url, body: JSON.parse(String(body)), headers: init?.headers });
      const next = scriptIn[turn++];
      return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json", "request-id": "req_1" } });
    }
    if (url === MEMBERS_URL) {
      const b = JSON.parse(String(body));
      calls.members.push(b);
      if (b.key !== "members-key") return Response.json({ ok: false, error: "unauthorized" });
      if (b.action === "members") return Response.json({ ok: true, emails: members });
      if (b.action === "sendCode") {
        if (!members.includes(b.email)) return Response.json({ ok: false, error: "not a member" });
        calls.codes.push({ email: b.email, code: b.code });
        return Response.json({ ok: true });
      }
      if (b.action === "bounce") {
        const i = members.indexOf(b.email);
        if (i >= 0) members.splice(i, 1); // the sheet marks the row, so they drop off the list
        return Response.json({ ok: true });
      }
    }
    if (url === "https://oauth2.googleapis.com/token" || url === "https://login.microsoftonline.com/common/oauth2/v2.0/token") {
      const form = Object.fromEntries(new URLSearchParams(String(body)));
      (calls.oauth ??= []).push({ url, form });
      if (form.code !== "GOOD-CODE") return Response.json({ error: "invalid_grant" }, { status: 400 });
      const enc = (o: any) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
      return Response.json({ id_token: `${enc({ alg: "RS256" })}.${enc(calls.idClaims)}.sig`, access_token: "x" });
    }
    if (url === "https://book.elitinerary.com/v1/guest/auth/external-auth") {
      const b = JSON.parse(String(body));
      calls.sso.push({ body: b, key: init?.headers?.["X-Liteapi-Key"] });
      return Response.json({ loginUrl: "https://book.elitinerary.com/auth/magic-login?token=ONE-TIME" });
    }
    if (url.includes("api.liteapi.travel")) {
      calls.lite.push({ url, body: body ? JSON.parse(String(body)) : undefined });
      if (url.includes("/data/hotels")) {
        const cc = new URL(url).searchParams.get("countryCode")?.toLowerCase();
        return Response.json({ data: HOTELS.filter((h) => h.country === cc) });
      }
      if (url.includes("/hotels/rates")) {
        const b = JSON.parse(String(body));
        const data = b.hotelIds.map((id: string) => rateFor(id, b.checkin)).filter(Boolean);
        return Response.json({ data });
      }
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  return {
    ANTHROPIC_API_KEY: "sk-test",
    LITEAPI_KEY: "lite-test",
    SESSION_SECRET: "test-session-secret-0123456789",
    MEMBERS_URL,
    MEMBERS_KEY: "members-key",
    KV: new MemoryKV(),
    FETCH,
  } as any;
}

export async function readEvents(res: Response) {
  const text = await res.text();
  return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export function mockEnv() {
  return makeEnv(script, newCalls());
}

// Savings calculator suppliers: liteAPI places + rates by placeId, and SerpApi Google Hotels.
// Wraps another mock FETCH; every supplier URL it answers is pushed to `log`.
export function compareFetch(inner: typeof fetch, log: string[]): typeof fetch {
  const price = (total: number) => ({ extracted_lowest: total, extracted_after_taxes_fees: total, extracted_before_taxes_fees: total - 40 });
  return (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    if (url.includes("api.liteapi.travel/v3.0/data/places")) {
      log.push(url);
      return Response.json({
        data: [
          { placeId: "ChIJ_sofitel_grand", displayName: "Sofitel Legend The Grand Amsterdam", formattedAddress: "Oudezijds Voorburgwal 197, 1012 EX Amsterdam, Netherlands", types: ["hotel"] },
          { placeId: "ChIJ_other", displayName: "Grand Hotel Amrâth Amsterdam", formattedAddress: "Prins Hendrikkade 108, Amsterdam, Netherlands", types: ["hotel"] },
        ],
      });
    }
    if (url.includes("api.liteapi.travel/v3.0/hotels/rates") && JSON.parse(String(init?.body)).placeId) {
      log.push(url);
      const b = JSON.parse(String(init.body));
      if (b.placeId !== "ChIJ_sofitel_grand") return new Response(null, { status: 204 });
      const room = (name: string, total: number, atHotel: number, refundable: boolean) => ({
        offerId: name,
        offerRetailRate: { amount: total, currency: "EUR" },
        rates: [
          {
            name,
            boardName: "Room Only",
            retailRate: { total: [{ amount: total, currency: "EUR" }], taxesAndFees: [{ included: false, amount: atHotel, currency: "EUR" }] },
            cancellationPolicies: { refundableTag: refundable ? "RFN" : "NRFN" },
          },
        ],
      });
      return Response.json({
        data: [
          { hotelId: "lpNEIGHBOUR", roomTypes: [room("Cheap Room", 300, 0, false)] },
          { hotelId: "lpGRAND", roomTypes: [room("Grand Suite", 1500, 18, true), room("Superior King", 690, 18, true)] },
        ],
        hotels: [
          { id: "lpNEIGHBOUR", name: "Hotel Estherea" },
          { id: "lpGRAND", name: "Sofitel Legend The Grand Amsterdam" },
        ],
      });
    }
    if (url.startsWith("https://serpapi.com/search.json")) {
      log.push(url);
      const p = new URL(url).searchParams;
      if (p.get("api_key") !== "serp-test") return Response.json({ error: "Invalid API key." }, { status: 401 });
      if (!p.get("property_token")) {
        return Response.json({
          properties: [
            { name: "Grand Hotel Amrâth Amsterdam", property_token: "tok_amrath" },
            { name: "Sofitel Legend The Grand Amsterdam", property_token: "tok_grand" },
          ],
        });
      }
      return Response.json({
        name: "Sofitel Legend The Grand Amsterdam",
        featured_prices: [{ source: "Sofitel Legend The Grand Amsterdam", official: true, link: "https://www.google.com/travel/clk?official", total_rate: price(790) }],
        prices: [
          { source: "Booking.com", link: "https://www.google.com/travel/clk?booking", total_rate: price(812) },
          { source: "Expedia.com", link: "https://www.google.com/travel/clk?expedia", total_rate: price(805) },
          { source: "Sofitel Legend The Grand Amsterdam", official: true, link: "https://www.google.com/travel/clk?official2", total_rate: price(830) },
        ],
      });
    }
    return inner(input, init);
  }) as typeof fetch;
}
