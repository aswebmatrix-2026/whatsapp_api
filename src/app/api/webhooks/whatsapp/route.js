import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { handleError, json } from "@/lib/auth/guard";
import { getAppSecret, getVerifyToken } from "@/services/whatsapp/credentials";
import { eventTypesOf, processWebhookPayload, redactPayload, summarizeItems } from "@/services/whatsapp/webhookProcessor";
import { beginDelivery, finishDelivery } from "@/services/webhookService";

/**
 * Public endpoint called by Meta. It has no session, so it is protected differently:
 *  GET  - Meta's verification handshake. Needs the verify token saved in WhatsApp Settings.
 *  POST - events. Needs a valid X-Hub-Signature-256 (HMAC of the raw body with your App Secret).
 */
const MAX_BODY = 1024 * 1024;
const text = (body, status) => new NextResponse(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// Set WEBHOOK_DEBUG=true in the environment to make a failed verification say WHY (no secrets are ever shown). Remove it afterwards.
const DEBUG = process.env.WEBHOOK_DEBUG === "true";
const deny = (reason) => text(DEBUG ? `Forbidden: ${reason}` : "Forbidden", 403);

export async function GET(request) {
  try {
    const p = request.nextUrl.searchParams;
    const expected = await getVerifyToken();
    const given = p.get("hub.verify_token") || "";
    const challenge = p.get("hub.challenge") || "";
    if (p.get("hub.mode") !== "subscribe") return deny("hub.mode is not 'subscribe'");
    if (!expected) return deny("no verify token is saved in this app's database (generate one in WhatsApp Settings on THIS deployment)");
    if (!same(given, expected)) return deny(`token does not match (you sent ${given.length} chars, saved token has ${String(expected).length} chars, saved token ends with '${String(expected).slice(-4)}')`);
    if (!/^[\w-]{1,200}$/.test(challenge)) return deny("hub.challenge must be letters, numbers, _ or - only");
    return text(challenge, 200);
  } catch (error) {
    console.error("[webhook] verification failed:", error.code || error.message);
    return deny(`server error: ${error.code || error.message}`);
  }
}

export async function POST(request) {
  try {
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    const raw = await request.text();
    if (raw.length > MAX_BODY) return NextResponse.json({ error: "Payload too large" }, { status: 413 });

    const secret = await getAppSecret();
    if (!secret) return NextResponse.json({ error: "Webhook is not configured: save the App Secret in WhatsApp Settings" }, { status: 503 });
    const signature = request.headers.get("x-hub-signature-256") || "";
    const expected = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
    if (!same(signature, expected)) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (payload?.object !== "whatsapp_business_account") return NextResponse.json({ ignored: true });

    // Meta has no delivery id, so the SHA-256 of the exact raw body identifies a delivery. Identical retries are recognised here;
    // individual statuses and messages are also idempotent in the processor (see webhookProcessor.js).
    const eventKey = createHash("sha256").update(raw).digest("hex");
    const begin = await beginDelivery({ eventType: eventTypesOf(payload), eventKey, payload: redactPayload(payload), items: summarizeItems(payload), signatureValid: true });
    // Already applied, or given up after repeated failures: acknowledge so Meta stops resending.
    if (begin.state === "done") return json({ received: true, duplicate: true });
    // Another worker holds this delivery right now. Ask Meta to try again later instead of applying it twice.
    if (begin.state === "busy") return NextResponse.json({ error: "Event is being processed. Retry later." }, { status: 503, headers: { "Cache-Control": "no-store" } });

    try {
      const summary = await processWebhookPayload(payload);
      await finishDelivery(begin.event._id);
      return json({ received: true, ...summary });
    } catch (error) {
      console.error("[webhook] processing failed:", error.message);
      const { finalFailure } = await finishDelivery(begin.event._id, { error: error.message });
      // Non-2xx makes Meta resend the same payload, which is then reprocessed. After MAX_ATTEMPTS the failure is recorded and acknowledged.
      if (finalFailure) return json({ received: true, processed: false });
      return NextResponse.json({ error: "Processing failed. Meta will retry this event." }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
  } catch (error) {
    return handleError(error);
  }
}