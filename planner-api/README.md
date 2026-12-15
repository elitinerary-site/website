# Elitinerary trip planner API

The backend for `planner.html`. A member describes a trip ("12 days Costa Rica and Nicaragua, 5-star boutique, from 29 Dec, about $25k"). A Claude agent sketches a route, finds matching hotels in the liteAPI (Nuitee) catalogue, checks live rates for each stop, and returns 1 to 3 route options. Every hotel links to `book.elitinerary.com` with the dates and guests filled in, so the member books each stay themselves.

**It only searches.** The code calls `GET /data/hotels` and `POST /hotels/rates` and nothing else: no prebook, no booking, no payment.

## How it works

- `src/index.ts`: Cloudflare Worker. Checks the sign-in token and origin, then streams progress lines and the final plan as newline-delimited JSON.
- `src/auth.ts` and `apps-script/planner-members.gs`: members-only sign-in, see below.
- `src/agent.ts`: the agent loop on the Claude Messages API (`claude-opus-5-5`, effort `medium`, server-side refusal fallback on). Tools: `find_hotels`, `check_rates`, `present_plan`. Capped at 14 model turns and 24 searches per plan.
- `src/liteapi.ts`: read-only liteAPI client and the booking link builder.
- Before a plan reaches the member, the server compares every stay's price with what `check_rates` actually returned. Matching stays use the live price, refundability and pay-at-hotel amount; anything else is marked "Price not confirmed". Booking links are built by the server, not by the model.
- Follow-ups ("more options for a $20–25k budget") send the previous plan back, and the agent re-checks any stay it keeps.

## Who can use it: accepted members only

Members sign in with the email address they applied with and a 6-digit code sent from members@elitinerary.com. The list of accepted members comes straight from the **Elitinerary – Applications** sheet, through a small Apps Script (`apps-script/planner-members.gs`):

- A row counts as accepted when **Your decision** is Invite, or when Your decision is empty, the **Agent recommendation** is Invite and the **Status** shows the invite was sent (Replied, Invited, Sent or Handled).
- If an email has several rows, the latest one wins.
- Setting Your decision to Decline removes access within 5 minutes, even for someone already signed in.
- People without an application row (you and Caroline) go in the script property `EXTRA_MEMBERS`.
- Someone who isn't a member sees the same "if this email belongs to a member, a code is on its way" message, but no email is sent. Codes expire after 10 minutes and stop working after 5 wrong tries. Sessions last 30 days.

## Deploy (one time, about 20 minutes)

You need a free Cloudflare account, an Anthropic API key (console.anthropic.com) and the liteAPI **production** key from dashboard.liteapi.travel.

**1. Members script (as members@elitinerary.com)**

1. Open the sheet "Elitinerary – Applications" > Extensions > Apps Script, and paste in `apps-script/planner-members.gs`.
2. Project Settings > Script properties: add `PLANNER_KEY` (a long random string) and `EXTRA_MEMBERS` (your own and Caroline's email, comma-separated).
3. Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone. Allow the permissions it asks for (read the sheet, send email). Copy the `/exec` URL.

**2. Worker**

```sh
cd planner-api
npm install
npx wrangler login
npx wrangler kv namespace create KV        # paste the id into wrangler.toml
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put LITEAPI_KEY
npx wrangler secret put MEMBERS_URL        # the Apps Script /exec URL
npx wrangler secret put MEMBERS_KEY        # the same value as PLANNER_KEY
npx wrangler secret put SESSION_SECRET     # any long random string
npx wrangler deploy
```

**3. Page**

`wrangler deploy` prints the address, for example `https://elitinerary-planner.<you>.workers.dev`. Put it in `planner.html`:

```html
<meta name="planner-api" content="https://elitinerary-planner.<you>.workers.dev">
```

The daily limit per member is `DAILY_LIMIT` in `wrangler.toml` (default 20 plans).

### Costs

- Claude: a typical plan is roughly 10 to 15 model turns. Expect around $0.50 to $2 per plan on Claude Opus 5.5. Set `MODEL = "claude-sonnet-5-5"` in `wrangler.toml` to roughly halve that.
- Cloudflare: the free plan allows 50 outgoing requests per call, and a plan uses up to about 40. If plans get cut off, the $5/month Workers Paid plan removes that limit.
- liteAPI: searches are free on the standard plan.

## Test

```sh
npm test          # end-to-end with Claude and liteAPI mocked
npm run typecheck
npm run mock      # mock API on :8787 for trying planner.html locally (sign in as sophie@example.com;
                  # the code is printed in the terminal)
```
