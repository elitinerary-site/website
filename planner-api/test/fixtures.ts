// Shared mocks: a scripted Claude conversation and a fake liteAPI.
function rateFor(hotelId: string, total: number, refundable = false, atHotel = 0) {
  return {
    hotelId,
    roomTypes: [
      {
        offerId: "o1",
        offerRetailRate: { amount: total, currency: "USD" },
        rates: [
          {
            name: "Villa with plunge pool",
            boardName: "Breakfast Included",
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

export function makeEnv(script: any[], calls: { anthropic: any[]; lite: any[] }) {
  let turn = 0;
  const FETCH = (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input.url ?? String(input);
    const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    if (url.includes("api.anthropic.com")) {
      calls.anthropic.push({ url, body: JSON.parse(String(body)), headers: init?.headers });
      const next = script[turn++];
      return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json", "request-id": "req_1" } });
    }
    if (url.includes("api.liteapi.travel")) {
      calls.lite.push({ url, body: body ? JSON.parse(String(body)) : undefined });
      if (url.includes("/data/hotels")) {
        const cc = new URL(url).searchParams.get("countryCode");
        const data =
          cc === "NI"
            ? [{ id: "lp547d6", name: "Jicaro Island Lodge", city: "Granada", country: "ni", stars: 5, rating: 9.8 }]
            : [
                { id: "lp85bdbd", name: "Nayara Springs", city: "La Fortuna", country: "cr", stars: 5, rating: 9.9 },
                { id: "lp65863f1b", name: "Nekajui", city: "Papagayo", country: "cr", stars: 5, rating: 10 },
              ];
        return Response.json({ data });
      }
      if (url.includes("/hotels/rates")) {
        const b = JSON.parse(String(body));
        const data = [];
        if (b.hotelIds.includes("lp85bdbd")) data.push(rateFor("lp85bdbd", 9104, false, 1184));
        if (b.hotelIds.includes("lp547d6")) data.push(rateFor("lp547d6", 2469, true));
        // Nekajui sold out: not in data
        return Response.json({ data });
      }
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  return {
    ANTHROPIC_API_KEY: "sk-test",
    LITEAPI_KEY: "lite-test",
    MEMBER_CODES: "rick:abcdef123456, caroline:zyxwvu987654",
    FETCH,
  } as any;
}

export async function readEvents(res: Response) {
  const text = await res.text();
  return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export const script = [
  msg([
    { type: "thinking", thinking: "", signature: "sig1" },
    { type: "tool_use", id: "tu1", name: "find_hotels", input: { country_code: "CR", star_rating: [5] } },
    { type: "tool_use", id: "tu2", name: "find_hotels", input: { country_code: "NI", star_rating: [5] } },
  ]),
  msg([
    { type: "tool_use", id: "tu3", name: "check_rates", input: { hotel_ids: ["lp547d6"], checkin: "2027-12-29", checkout: "2028-01-01" } },
    { type: "tool_use", id: "tu4", name: "check_rates", input: { hotel_ids: ["lp85bdbd", "lp65863f1b"], checkin: "2028-01-01", checkout: "2028-01-05" } },
  ]),
  msg([
    {
      type: "tool_use",
      id: "tu5",
      name: "present_plan",
      input: {
        title: "Costa Rica & Nicaragua",
        summary: "Nicaragua first, then Arenal.",
        routes: [
          {
            name: "Route A",
            recommended: true,
            arrive: "Managua (MGA)",
            depart: "Liberia (LIR)",
            stays: [
              { hotel_id: "lp547d6", hotel_name: "Jicaro Island Lodge", checkin: "2027-12-29", checkout: "2028-01-01", room: "Casita", price: 2469 },
              { hotel_id: "lp85bdbd", hotel_name: "Nayara Springs", checkin: "2028-01-01", checkout: "2028-01-05", room: "Springs Villa", price: 9104 },
              // A made-up price the server must flag as unverified
              { hotel_id: "lp65863f1b", hotel_name: "Nekajui", checkin: "2028-01-05", checkout: "2028-01-07", room: "Suite", price: 5000 },
            ],
            transfers: ["29 Dec: fly into Managua"],
          },
        ],
        sold_out: ["Nekajui (1 to 5 Jan)"],
      },
    },
  ]),
];


export function mockEnv() {
  return makeEnv(script, { anthropic: [], lite: [] });
}
