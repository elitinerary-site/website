// Thin, read-only client for the liteAPI (Nuitee) endpoints the planner needs.
// It only searches hotels and rates. It never calls prebook or book.

const BASE = "https://api.liteapi.travel/v3.0";

export interface HotelSummary {
  id: string;
  name: string;
  city?: string;
  country?: string;
  stars?: number;
  rating?: number;
  reviews?: number;
  address?: string;
  latitude?: number;
  longitude?: number;
}

export interface Offer {
  room: string;
  board: string;
  total: number;
  payAtHotel: number;
  currency: string;
  refundable: boolean;
}

export interface HotelRates {
  hotelId: string;
  offers: Offer[]; // cheapest first
}

export interface FindHotelsInput {
  country_code: string;
  city_name?: string;
  latitude?: number;
  longitude?: number;
  radius_km?: number;
  ai_search?: string;
  hotel_name?: string;
  star_rating?: number[];
  min_rating?: number;
  limit?: number;
}

export interface RatesInput {
  hotel_ids: string[];
  checkin: string;
  checkout: string;
  adults: number;
  children_ages?: number[];
}

export class LiteApi {
  private apiKey: string;
  private currency: string;
  private nationality: string;
  private fetchImpl: typeof fetch;

  constructor(apiKey: string, currency = "USD", nationality = "US", fetchImpl: typeof fetch = fetch) {
    this.apiKey = apiKey;
    this.currency = currency;
    this.nationality = nationality;
    this.fetchImpl = fetchImpl;
  }

  private async call(path: string, init: RequestInit = {}): Promise<any> {
    const res = await this.fetchImpl(BASE + path, {
      ...init,
      headers: {
        "X-API-Key": this.apiKey,
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`liteAPI ${res.status}: ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : {};
  }

  async findHotels(q: FindHotelsInput): Promise<HotelSummary[]> {
    const p = new URLSearchParams();
    p.set("countryCode", q.country_code.toUpperCase());
    if (q.city_name) p.set("cityName", q.city_name);
    if (q.latitude != null && q.longitude != null) {
      p.set("latitude", String(q.latitude));
      p.set("longitude", String(q.longitude));
      p.set("radius", String(Math.max(1000, Math.round((q.radius_km ?? 25) * 1000))));
    }
    if (q.ai_search) p.set("aiSearch", q.ai_search);
    if (q.hotel_name) p.set("hotelName", q.hotel_name);
    if (q.star_rating?.length) p.set("starRating", q.star_rating.map((s) => s.toFixed(1)).join(","));
    if (q.min_rating != null) p.set("minRating", String(q.min_rating));
    p.set("limit", String(Math.min(Math.max(q.limit ?? 30, 1), 50)));
    p.set("timeout", "8");
    const json = await this.call(`/data/hotels?${p}`);
    const list: any[] = Array.isArray(json?.data) ? json.data : [];
    return list
      .filter((h) => h && h.id)
      .map((h) => ({
        id: String(h.id),
        name: String(h.name ?? h.id),
        city: h.city ?? undefined,
        country: (h.country ?? h.countryCode ?? undefined)?.toString().toUpperCase(),
        stars: num(h.stars ?? h.starRating),
        rating: num(h.rating),
        reviews: num(h.reviewCount),
        address: h.address ?? undefined,
        latitude: num(h.latitude),
        longitude: num(h.longitude),
      }));
  }

  async rates(q: RatesInput): Promise<HotelRates[]> {
    const body = {
      hotelIds: q.hotel_ids.slice(0, 20),
      checkin: q.checkin,
      checkout: q.checkout,
      occupancies: [{ adults: q.adults, children: q.children_ages ?? [] }],
      currency: this.currency,
      guestNationality: this.nationality,
      timeout: 8,
    };
    const json = await this.call(`/hotels/rates`, { method: "POST", body: JSON.stringify(body) });
    const data: any[] = Array.isArray(json?.data) ? json.data : [];
    return data.map((h) => ({ hotelId: String(h.hotelId), offers: cheapestOffers(h) }));
  }
}

function num(v: unknown): number | undefined {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function cheapestOffers(hotel: any, max = 6): Offer[] {
  const offers: Offer[] = [];
  for (const rt of hotel?.roomTypes ?? []) {
    const rates: any[] = rt?.rates ?? [];
    const first = rates[0];
    if (!first) continue;
    const total =
      num(rt?.offerRetailRate?.amount) ??
      rates.reduce((s, r) => s + (num(r?.retailRate?.total?.[0]?.amount) ?? 0), 0);
    if (!total) continue;
    const currency = rt?.offerRetailRate?.currency ?? first?.retailRate?.total?.[0]?.currency ?? "USD";
    let payAtHotel = 0;
    for (const r of rates) {
      for (const t of r?.retailRate?.taxesAndFees ?? []) {
        if (t && t.included === false) payAtHotel += num(t.amount) ?? 0;
      }
    }
    offers.push({
      room: String(first.name ?? "Room"),
      board: String(first.boardName ?? first.boardType ?? ""),
      total: round(total),
      payAtHotel: round(payAtHotel),
      currency,
      refundable: rates.every((r) => r?.cancellationPolicies?.refundableTag === "RFN"),
    });
  }
  offers.sort((a, b) => a.total - b.total);
  // Keep the cheapest few, plus the cheapest refundable one if it fell outside.
  const top = offers.slice(0, max);
  const refundable = offers.find((o) => o.refundable);
  if (refundable && !top.includes(refundable)) top.push(refundable);
  // Also keep the most expensive offer so the agent sees the top room category.
  const priciest = offers[offers.length - 1];
  if (priciest && !top.includes(priciest)) top.push(priciest);
  return top;
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}

export function bookingLink(
  hotelId: string,
  checkin: string,
  checkout: string,
  adults: number,
  childrenAges: number[] = [],
  currency = "USD",
): string {
  const occ = btoa(JSON.stringify([{ rooms: 1, adults, children: childrenAges }]));
  const p = new URLSearchParams({
    checkin,
    checkout,
    rooms: "1",
    adults: String(adults),
    occupancies: occ,
    currency,
    language: "en",
  });
  return `https://book.elitinerary.com/hotels/${encodeURIComponent(hotelId)}?${p}`;
}
