// Live savings calculator: one hotel, one set of dates, three prices side by side.
//
//   Booking.com and the hotel's own website: from Google Hotels, through SerpApi (secret SERPAPI_KEY).
//   Elitinerary member price: live from liteAPI, the same supplier as book.elitinerary.com.
//
// POST /compare/hotels {q}  -> {hotels: [{placeId, name, address}]}   (hotel picker, liteAPI places)
// POST /compare {placeId, name, address, checkin, checkout, adults}   (optional Bearer token)
//   -> {hotel, nights, currency, booking, direct, member, saving, memberLocked}
//
// Every price is the all-in total for the stay (taxes and fees included, also those paid at the hotel).
// Who sees the member price is set by COMPARE_MEMBER_PRICE (wrangler.toml):
//   "members" only signed-in members see the price and the saving
//   "saving"  everyone sees the saving in euros and percent; only members see the exact price (default)
//   "public"  everyone sees everything
// Results are cached for an hour per hotel and dates, so repeat lookups don't use SerpApi searches.

import { bookingLink } from "./liteapi.ts";

export interface CompareEnv {
  LITEAPI_KEY: string;
  SERPAPI_KEY?: string;
  COMPARE_CURRENCY?: string; // default EUR
  COMPARE_MEMBER_PRICE?: string;
  COMPARE_DAILY_LIMIT?: string; // lookups per visitor per day, default 20 (members: 3x)
  KV: KVNamespace;
  FETCH?: typeof fetch;
}

export interface Price {
  total: number;
  source: string;
  link?: string;
}

export interface MemberPrice extends Price {
  room: string;
  board: string;
  refundable: boolean;
}

export interface Comparison {
  hotel: { name: string; address?: string };
  checkin: string;
  checkout: string;
  nights: number;
  adults: number;
  currency: string;
  booking: Price | null;
  direct: Price | null;
  member: MemberPrice | null;
}

const LITE = "https://api.liteapi.travel/v3.0";
const DAY = 86400000;

function f(env: CompareEnv) {
  return env.FETCH ?? fetch.bind(globalThis);
}

// ---------- hotel picker ----------

export async function findHotels(env: CompareEnv, rawQ: unknown) {
  const q = String(rawQ ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (q.length < 3) return { status: 400, body: { error: "Type at least 3 letters of the hotel name" } };
  const key = "cmpq:" + q.toLowerCase();
  const cached = await env.KV.get(key);
  if (cached) return { status: 200, body: JSON.parse(cached) };
  const p = new URLSearchParams({ textQuery: q, type: "hotel", language: "en" });
  const res = await f(env)(`${LITE}/data/places?${p}`, { headers: { "X-API-Key": env.LITEAPI_KEY.trim(), accept: "application/json" } });
  if (!res.ok) throw new Error(`liteAPI places ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json: any = await res.json();
  const hotels = (Array.isArray(json?.data) ? json.data : [])
    .filter((p: any) => p?.placeId)
    .slice(0, 8)
    .map((p: any) => ({ placeId: String(p.placeId), name: String(p.displayName ?? p.name ?? ""), address: String(p.formattedAddress ?? "") }));
  const body = { hotels };
  await env.KV.put(key, JSON.stringify(body), { expirationTtl: 7 * 24 * 3600 });
  return { status: 200, body };
}

// ---------- comparison ----------

export interface CompareInput {
  placeId: string;
  name: string;
  address?: string;
  checkin: string;
  checkout: string;
  adults: number;
}

export function parseInput(body: any, today = new Date()): CompareInput | string {
  const placeId = String(body?.placeId ?? "").trim();
  const name = String(body?.name ?? "").trim().slice(0, 120);
  const address = String(body?.address ?? "").trim().slice(0, 200);
  const checkin = String(body?.checkin ?? "");
  const checkout = String(body?.checkout ?? "");
  if (!/^[A-Za-z0-9_-]{5,300}$/.test(placeId) || !name) return "Pick a hotel from the list";
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(checkin) || !iso.test(checkout)) return "Pick check-in and check-out dates";
  const a = Date.parse(checkin + "T00:00:00Z"), b = Date.parse(checkout + "T00:00:00Z");
  const t = Date.parse(today.toISOString().slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "Pick check-in and check-out dates";
  if (a < t) return "Check-in can't be in the past";
  if (a > t + 500 * DAY) return "Check-in can be at most 500 days ahead";
  const nights = Math.round((b - a) / DAY);
  if (nights < 1) return "Check-out must be after check-in";
  if (nights > 30) return "Compare at most 30 nights at a time";
  const n = parseInt(String(body?.adults ?? 2), 10);
  const adults = Number.isFinite(n) ? Math.min(6, Math.max(1, n)) : 2;
  return { placeId, name, address, checkin, checkout, adults };
}

export async function compare(env: CompareEnv, input: CompareInput, trace: string[] = []): Promise<Comparison> {
  const currency = (env.COMPARE_CURRENCY || "EUR").toUpperCase();
  const key = `cmp:${input.placeId}|${input.checkin}|${input.checkout}|${input.adults}|${currency}`;
  const cached = await env.KV.get(key);
  if (cached) {
    trace.push("from cache");
    return JSON.parse(cached);
  }

  const nights = Math.round((Date.parse(input.checkout) - Date.parse(input.checkin)) / DAY);
  const [google, member] = await Promise.all([
    googlePrices(env, input, currency, trace).catch((e) => {
      console.error("google hotels failed", e);
      trace.push("google failed: " + String((e as Error)?.message ?? e).slice(0, 200));
      return { booking: null, direct: null };
    }),
    memberPrice(env, input, currency, trace).catch((e) => {
      console.error("member price failed", e);
      trace.push("member failed: " + String((e as Error)?.message ?? e).slice(0, 200));
      return null;
    }),
  ]);
  const out: Comparison = {
    hotel: { name: input.name, address: input.address || undefined },
    checkin: input.checkin,
    checkout: input.checkout,
    nights,
    adults: input.adults,
    currency,
    booking: google.booking,
    direct: google.direct,
    member,
  };
  // Cache only complete lookups, so a hiccup at one supplier isn't remembered for an hour.
  if ((out.booking || out.direct || out.member) && !trace.some((t) => t.includes("failed"))) await env.KV.put(key, JSON.stringify(out), { expirationTtl: 3600 });
  return out;
}

// What the visitor gets to see, depending on COMPARE_MEMBER_PRICE and whether they're signed in.
export function present(c: Comparison, mode: string | undefined, signedIn: boolean) {
  const others = [c.booking, c.direct].filter((p): p is Price => !!p);
  const best = others.length ? others.reduce((a, b) => (b.total < a.total ? b : a)) : null;
  const saving =
    c.member && best
      ? { amount: round(best.total - c.member.total), pct: round(((best.total - c.member.total) / best.total) * 100, 1), vs: best.source }
      : null;
  const m = (mode || "saving").toLowerCase();
  const showPrice = signedIn || m === "public";
  const showSaving = showPrice || m === "saving";
  return {
    ...c,
    member: showPrice ? c.member : c.member ? { available: true, link: c.member.link } : null,
    saving: showSaving ? saving : null,
    memberLocked: !showPrice && !!c.member,
    signedIn,
  };
}

// ---------- Google Hotels via SerpApi ----------

async function serp(env: CompareEnv, params: Record<string, string>) {
  const p = new URLSearchParams({ engine: "google_hotels", hl: "en", gl: "nl", ...params, api_key: env.SERPAPI_KEY!.trim() });
  const res = await f(env)(`https://serpapi.com/search.json?${p}`, { headers: { accept: "application/json" } });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) {
    // "Google Hotels hasn't returned any results" just means no prices for these dates.
    if (/hasn't returned any results/i.test(String(json?.error ?? ""))) return {};
    throw new Error(`SerpApi ${res.status}: ${String(json?.error ?? "").slice(0, 200)}`);
  }
  return json;
}

async function googlePrices(
  env: CompareEnv,
  input: CompareInput,
  currency: string,
  trace: string[],
): Promise<{ booking: Price | null; direct: Price | null }> {
  if (!env.SERPAPI_KEY) {
    trace.push("google: no SERPAPI_KEY");
    return { booking: null, direct: null };
  }
  const base = {
    check_in_date: input.checkin,
    check_out_date: input.checkout,
    adults: String(input.adults),
    currency,
  };
  const city = (input.address ?? "").split(",").slice(-3).join(",").trim();
  let json: any = await serp(env, { ...base, q: [input.name, city].filter(Boolean).join(", ") });
  // A list instead of one property: open the best name match.
  if (!json?.prices && !json?.featured_prices && Array.isArray(json?.properties)) {
    const pick = bestMatch(input.name, json.properties, (p: any) => String(p?.name ?? ""));
    trace.push(`google: list of ${json.properties.length}, picked ${pick?.name ?? "none"}`);
    if (!pick?.property_token) return { booking: null, direct: null };
    json = await serp(env, { ...base, q: input.name, property_token: String(pick.property_token) });
  } else if (json?.name && similarity(input.name, String(json.name)) < 0.34) {
    trace.push(`google: different hotel (${json.name})`);
    return { booking: null, direct: null };
  }
  const all: any[] = [...(json?.featured_prices ?? []), ...(json?.prices ?? [])];
  const nights = Math.round((Date.parse(input.checkout) - Date.parse(input.checkin)) / DAY);
  const total = (p: any) => {
    const t = num(p?.total_rate?.extracted_after_taxes_fees) ?? num(p?.total_rate?.extracted_lowest) ?? num(p?.total_rate?.extracted_display_price);
    if (t) return t;
    const n = num(p?.rate_per_night?.extracted_after_taxes_fees) ?? num(p?.rate_per_night?.extracted_lowest) ?? num(p?.rate_per_night?.extracted_display_price);
    return n ? n * nights : undefined;
  };
  trace.push(
    `google: ${json?.name ?? "?"}, sources: ` +
      (all.map((p) => `${p?.source}${p?.official ? " (official)" : ""} ${total(p) ?? "-"}`).join(" | ") || "none"),
  );
  const cheapest = (list: any[]): Price | null => {
    let best: Price | null = null;
    for (const p of list) {
      const t = total(p);
      if (t && (!best || t < best.total)) best = { total: round(t), source: String(p.source ?? ""), link: safeLink(p.link) };
    }
    return best;
  };
  const booking = cheapest(all.filter((p) => /^booking\.com$/i.test(String(p?.source ?? "").trim())));
  // The hotel's own site: marked official by Google; failing that, the chain's own site (same brand as the hotel).
  let direct = cheapest(all.filter((p) => p?.official === true));
  if (!direct) {
    const own = all.filter((p) => {
      const src = String(p?.source ?? "");
      return !OTA.test(src) && similarity(src, input.name) >= 0.5;
    });
    direct = cheapest(own);
  }
  return { booking, direct };
}

// ---------- Elitinerary member price via liteAPI ----------

async function memberPrice(env: CompareEnv, input: CompareInput, currency: string, trace: string[]): Promise<MemberPrice | null> {
  // First the place narrowed to the hotel's name, then the whole place with a name match.
  let hotel = await liteHotel(env, input, currency, true, trace);
  if (!hotel) hotel = await liteHotel(env, input, currency, false, trace);
  if (!hotel) return null;
  return cheapestRoom(hotel, input, currency);
}

async function liteHotel(env: CompareEnv, input: CompareInput, currency: string, byName: boolean, trace: string[]): Promise<any> {
  const body: Record<string, unknown> = {
    placeId: input.placeId,
    checkin: input.checkin,
    checkout: input.checkout,
    occupancies: [{ adults: input.adults, children: [] }],
    currency,
    guestNationality: "NL",
    includeHotelData: true,
    limit: 40,
    timeout: 8,
  };
  if (byName) body.hotelName = input.name;
  const tag = byName ? "liteAPI by name" : "liteAPI by place";
  const res = await f(env)(`${LITE}/hotels/rates`, {
    method: "POST",
    headers: { "X-API-Key": env.LITEAPI_KEY.trim(), accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = res.status === 204 ? "" : await res.text();
  if (!res.ok) {
    trace.push(`${tag}: ${res.status} ${text.slice(0, 160)}`);
    if (res.status < 500) return null;
    throw new Error(`liteAPI rates ${res.status}: ${text.slice(0, 200)}`);
  }
  const json: any = text ? JSON.parse(text) : {};
  const data: any[] = Array.isArray(json?.data) ? json.data : [];
  const names = new Map<string, string>();
  for (const h of json?.hotels ?? []) if (h?.id) names.set(String(h.id), String(h.name ?? ""));
  const nameOf = (h: any) => names.get(String(h?.hotelId)) ?? String(h?.hotel?.name ?? h?.name ?? "");
  trace.push(`${tag}: ${res.status}, ${data.length} hotels${data.length ? ": " + data.slice(0, 6).map((h) => nameOf(h) || h?.hotelId).join(" | ") : ""}`);
  if (!data.length) return null;
  const match = bestMatch(input.name, data, nameOf);
  if (match) return match;
  // Asked by name and only one hotel came back without a name: that's the one.
  if (byName && data.length === 1 && !nameOf(data[0])) return data[0];
  return null;
}

function cheapestRoom(hotel: any, input: CompareInput, currency: string): MemberPrice | null {
  let best: MemberPrice | null = null;
  for (const rt of hotel?.roomTypes ?? []) {
    const rates: any[] = rt?.rates ?? [];
    const first = rates[0];
    if (!first) continue;
    const total =
      num(rt?.offerRetailRate?.amount) ?? rates.reduce((s, r) => s + (num(r?.retailRate?.total?.[0]?.amount) ?? 0), 0);
    if (!total) continue;
    let atHotel = 0;
    for (const r of rates) for (const t of r?.retailRate?.taxesAndFees ?? []) if (t && t.included === false) atHotel += num(t.amount) ?? 0;
    const allIn = round(total + atHotel);
    if (!best || allIn < best.total) {
      best = {
        total: allIn,
        source: "Elitinerary",
        room: String(first.name ?? "Room"),
        board: String(first.boardName ?? first.boardType ?? ""),
        refundable: rates.every((r) => r?.cancellationPolicies?.refundableTag === "RFN"),
        link: bookingLink(String(hotel.hotelId), input.checkin, input.checkout, input.adults, [], currency),
      };
    }
  }
  return best;
}

// ---------- helpers ----------

const OTA = /booking\.com|expedia|hotels\.com|agoda|trip\.com|priceline|orbitz|travelocity|kayak|trivago|vio|zenhotels|super\.com|hotelscombined|ebookers|lastminute|opodo|edreams|mrandmrssmith|tablet/i;

const STOP = new Set(["hotel", "the", "and", "&", "by", "a", "an", "de", "la", "le", "el", "resort", "spa", "hotels", "-", "at", "of"]);
function tokens(s: string) {
  return new Set(
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t && !STOP.has(t)),
  );
}

export function similarity(a: string, b: string) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  return both / Math.min(A.size, B.size);
}

function bestMatch<T>(name: string, list: T[], nameOf: (x: T) => string, min = 0.5): T | null {
  let best: T | null = null, score = 0;
  for (const x of list) {
    const s = similarity(name, nameOf(x));
    if (s > score) (best = x), (score = s);
  }
  return score >= min ? best : null;
}

function safeLink(v: unknown) {
  const s = String(v ?? "");
  return s.startsWith("https://") ? s : undefined;
}

function num(v: unknown): number | undefined {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function round(n: number, d = 2) {
  const k = 10 ** d;
  return Math.round(n * k) / k;
}

// Per-visitor daily limit (by IP, or by member email when signed in).
export async function underLimit(env: CompareEnv, who: string, signedIn: boolean) {
  const base = parseInt(env.COMPARE_DAILY_LIMIT ?? "20", 10) || 20;
  const limit = signedIn ? base * 3 : base;
  const key = `cmpuse:${who}:${new Date().toISOString().slice(0, 10)}`;
  const used = parseInt((await env.KV.get(key)) ?? "0", 10);
  if (used >= limit) return false;
  await env.KV.put(key, String(used + 1), { expirationTtl: 60 * 60 * 48 });
  return true;
}
