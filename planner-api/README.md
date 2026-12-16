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

## Live savings calculator (home page)

The calculator on elitinerary.com lets anyone pick a hotel and dates and compares three all-in totals for the stay (taxes and fees included, also what's paid at the hotel):

- **Booking.com** and **the hotel's own website**: from Google Hotels, through [SerpApi](https://serpapi.com) (`SERPAPI_KEY`). The hotel website is the price Google marks as official.
- **Elitinerary member price**: live from liteAPI, the same supplier as book.elitinerary.com.

Code: `src/compare.ts`, endpoints `POST /compare/hotels` (hotel picker, liteAPI places) and `POST /compare`. Results are cached for an hour per hotel and dates, and each visitor gets `COMPARE_DAILY_LIMIT` checks a day (members 3x).

`COMPARE_MEMBER_PRICE` in `wrangler.toml` decides who sees what: `saving` (the default: everyone sees the saving in euros and percent, signed-in members also see the exact price, room and a booking link), `members` (only members see the saving) or `public`.

Without `SERPAPI_KEY` there are no live Booking.com or hotel-website prices: members still see their own price, and anyone can type the other two prices in by hand. SerpApi's free plan has 250 searches a month; a check uses 1 or 2, and cached checks use none. The Starter plan ($25/month) has 1,000.

## Who can use it: accepted members only

Members sign in with the email address they applied with and a 6-digit code sent from members@elitinerary.com. The list of accepted members comes straight from the **Elitinerary – Applications** sheet, through a small Apps Script (`apps-script/planner-members.gs`):

- A row counts as accepted when **Your decision** is Invite, or when Your decision is empty, the **Agent recommendation** is Invite and the **Status** shows the invite was sent (Replied, Invited, Sent or Handled).
- If an email has several rows, the latest one wins.
- Setting Your decision to Decline removes access within 5 minutes, even for someone already signed in.
- People without an application row (you and Caroline) go in the script property `EXTRA_MEMBERS`.
- Someone who isn't a member sees the same "if this email belongs to a member, a code is on its way" message, but no email is sent. Codes expire after 10 minutes and stop working after 5 wrong tries. Sessions last 30 days.

## Deploy (through GitHub)

The workflow `.github/workflows/planner-api.yml` runs the tests on every pull request. On every change to `planner-api/` on `main`, or when you run it by hand (Actions > Trip planner API > Run workflow), it:

1. runs the tests,
2. finds or creates the KV namespace,
3. deploys the Worker to Cloudflare with the secrets below,
4. checks `/health`, and
5. writes the Worker's address into `planner.html`, so the page connects by itself.

If secrets are missing, it skips the deploy and lists the missing ones in the run summary.

### One-time setup

**1. Members script (as members@elitinerary.com, about 5 minutes)**

1. Open the sheet "Elitinerary – Applications" > Extensions > Apps Script, and paste in `apps-script/planner-members.gs`.
2. Project Settings > Script properties: add `PLANNER_KEY` (a long random string, for example from a password generator) and `EXTRA_MEMBERS` (`rick@firm24.com,caroline.eckhardt@monaco.edu`).
3. Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone. Allow the permissions it asks for (read the sheet, send email). Copy the `/exec` URL.

**2. Cloudflare (about 3 minutes)**

1. In the Cloudflare dashboard, open Workers & Pages once, so your `workers.dev` subdomain exists.
2. Copy the Account ID shown there.
3. My Profile > API Tokens > Create Token > template "Edit Cloudflare Workers" > Create. Copy the token.

**3. GitHub secrets**

In the repository: Settings > Secrets and variables > Actions > New repository secret. Add:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the token from step 2 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from step 2 |
| `ANTHROPIC_API_KEY` | from console.anthropic.com |
| `LITEAPI_KEY` | liteAPI production key, dashboard.liteapi.travel |
| `MEMBERS_URL` | the `/exec` URL from step 1 |
| `MEMBERS_KEY` | the same value as `PLANNER_KEY` in step 1 |
| `SESSION_SECRET` | optional, another long random string |
| `SERPAPI_KEY` | optional, serpapi.com > Dashboard > Your Private API Key: Booking.com and hotel-website prices in the savings calculator |

**4. Run it**

Actions > Trip planner API > Run workflow. When it's green, the planner is live at elitinerary.com/planner.html.

The daily limit per member is `DAILY_LIMIT` in `wrangler.toml` (default 20 plans).

### Deploying by hand instead

`npx wrangler login`, then `npx wrangler kv namespace create elitinerary-planner-KV` (put the id in `wrangler.toml`), `npx wrangler secret put` for each secret above, and `npx wrangler deploy`. Put the printed address in the `planner-api` meta tag in `planner.html`.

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

## Sign in with Google or Microsoft

`login.html` shows "Continue with Google" and "Continue with Microsoft" when the Worker has the keys
(`GET /auth/providers`). The Worker swaps the provider's code for an ID token, takes the verified email,
checks it against the member list and hands a session token back to `login.html` in the URL fragment.
The email code stays as the fallback. See `src/oauth.ts`.

- Google Cloud > APIs & Services > Credentials > Create OAuth client ID (Web application).
  Redirect URI: `https://elitinerary-planner.members-b9d.workers.dev/oauth/google/callback`.
  Repository secrets `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- Azure portal > App registrations > New registration, "Accounts in any organizational directory and personal
  Microsoft accounts", Web redirect URI `https://elitinerary-planner.members-b9d.workers.dev/oauth/microsoft/callback`.
  Certificates & secrets > New client secret. Repository secrets `MS_CLIENT_ID` (Application ID), `MS_CLIENT_SECRET`.
  Work accounts are accepted only with the optional `xms_edov` claim (Token configuration > Add optional claim).
