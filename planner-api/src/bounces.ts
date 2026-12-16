// Automatic handling of member addresses that can't receive email.
//
// Brevo calls POST /brevo/events?token=... for every transactional email event (the deploy workflow
// registers that webhook). For a hard bounce, an invalid address, a block or a spam complaint we:
//  1. tell the members Apps Script, which marks the member's row in the Applications sheet
//     ("Email status" = Bounced) and leaves them out of the member list, so no more codes go out;
//  2. if the sheet can't be reached, keep a flag in KV for 30 days so codes stop anyway.
// Clearing "Email status" in the sheet gives the member access again.

import { normEmail, callMembers, type AuthEnv } from "./auth.ts";

export const BAD_EVENTS = new Set(["hard_bounce", "invalid_email", "blocked", "spam", "hardBounce", "invalid"]);
const FLAG_TTL = 30 * 24 * 3600;

async function hmacHex(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The secret in the webhook address. The workflow computes the same value from MEMBERS_KEY.
export async function webhookToken(env: AuthEnv) {
  const key = String(env.MEMBERS_KEY ?? "").trim();
  if (!key) return "";
  return (await hmacHex(key, "brevo-webhook")).slice(0, 32);
}

export async function isBounced(env: AuthEnv, email: string) {
  return (await env.KV.get(`bounced:${normEmail(email)}`)) !== null;
}

export async function handleBrevoEvents(env: AuthEnv, token: string | null, body: unknown): Promise<{ status: number; body: any }> {
  const expected = await webhookToken(env);
  if (!expected || token !== expected) return { status: 401, body: { error: "unauthorized" } };

  const events = (Array.isArray(body) ? body : [body]).filter((e) => e && typeof e === "object") as any[];
  let flagged = 0;
  for (const e of events) {
    const event = String(e.event ?? "");
    const email = normEmail(e.email);
    if (!BAD_EVENTS.has(event) || !email.includes("@")) continue;
    const reason = String(e.reason ?? "").slice(0, 200);
    console.log("address flagged", event, email);
    try {
      await callMembers(env, { action: "bounce", email, event, reason });
    } catch (err) {
      console.error("could not mark bounce in the sheet", email, err);
      await env.KV.put(`bounced:${email}`, JSON.stringify({ event, reason, at: new Date().toISOString() }), {
        expirationTtl: FLAG_TTL,
      });
    }
    flagged++;
  }
  // Always 200 for a valid token, so Brevo doesn't retry events we chose to ignore.
  return { status: 200, body: { ok: true, flagged } };
}
