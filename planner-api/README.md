# Elitinerary trip planner API

The backend for `planner.html`. A member describes a trip ("12 days Costa Rica and Nicaragua, 5-star boutique, from 29 Dec, about $25k"). A Claude agent sketches a route, finds matching hotels in the liteAPI (Nuitee) catalogue, checks live rates for each stop, and returns 1 to 3 route options. Every hotel links to `book.elitinerary.com` with the dates and guests filled in, so the member books each stay themselves.

**It only searches.** The code calls `GET /data/hotels` and `POST /hotels/rates` and nothing else: no prebook, no booking, no payment.

## How it works

- `src/index.ts`: Cloudflare Worker. Checks the member code and origin, then streams progress lines and the final plan as newline-delimited JSON.
- `src/agent.ts`: the agent loop on the Claude Messages API (`claude-opus-5-5`, effort `medium`, server-side refusal fallback on). Tools: `find_hotels`, `check_rates`, `present_plan`. Capped at 14 model turns and 24 searches per plan.
- `src/liteapi.ts`: read-only liteAPI client and the booking link builder.
- Before a plan reaches the member, the server compares every stay's price with what `check_rates` actually returned. Matching stays use the live price, refundability and pay-at-hotel amount; anything else is marked "Price not confirmed". Booking links are built by the server, not by the model.
- Follow-ups ("more options for a $20–25k budget") send the previous plan back, and the agent re-checks any stay it keeps.

## Deploy (one time, about 15 minutes)

You need a free Cloudflare account, an Anthropic API key (console.anthropic.com) and the liteAPI **production** key from dashboard.liteapi.travel.

```sh
cd planner-api
npm install
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put LITEAPI_KEY
npx wrangler secret put MEMBER_CODES     # e.g. rick:7f3k-long-random,caroline:9x2p-long-random
npx wrangler deploy
```

`wrangler deploy` prints the address, for example `https://elitinerary-planner.<you>.workers.dev`. Put it in `planner.html`:

```html
<meta name="planner-api" content="https://elitinerary-planner.<you>.workers.dev">
```

### Member codes

`MEMBER_CODES` is a comma-separated list of `name:code` pairs, one per member, each code at least 8 characters. Give each member their own code with their invite; remove a pair and run `wrangler secret put MEMBER_CODES` again to revoke one.

### Optional daily limit

To cap plans per member per day (default 20, set `DAILY_LIMIT` in `wrangler.toml`):

```sh
npx wrangler kv namespace create USAGE
```

Paste the id into the commented `[[kv_namespaces]]` block in `wrangler.toml` and deploy again.

### Costs

- Claude: a typical plan is roughly 10 to 15 model turns. Expect around $0.50 to $2 per plan on Claude Opus 5.5. Set `MODEL = "claude-sonnet-5-5"` in `wrangler.toml` to roughly halve that.
- Cloudflare: the free plan allows 50 outgoing requests per call, and a plan uses up to about 40. If plans get cut off, the $5/month Workers Paid plan removes that limit.
- liteAPI: searches are free on the standard plan.

## Test

```sh
npm test          # end-to-end with Claude and liteAPI mocked
npm run typecheck
npm run mock      # mock API on :8787 for trying planner.html locally
```
