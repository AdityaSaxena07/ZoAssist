// Local STUB of the Razorpay REST API + hosted checkout, for browser E2E only.
// It is NOT Razorpay and proves nothing about Razorpay itself; it lets the real ZoAssist client and
// server (signature verification, order binding, settlement, webhook) run end to end locally.
//
// Usage: STUB_KEY_SECRET=... STUB_WEBHOOK_SECRET=... BACKEND=http://127.0.0.1:4100 node stub-gateway.mjs [port]
import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";

const PORT = Number(process.argv[2] || 4199);
const KEY_SECRET = process.env.STUB_KEY_SECRET;
const WEBHOOK_SECRET = process.env.STUB_WEBHOOK_SECRET;
const BACKEND = process.env.BACKEND || "http://127.0.0.1:4100";
if (!KEY_SECRET || !WEBHOOK_SECRET) throw new Error("STUB_KEY_SECRET and STUB_WEBHOOK_SECRET are required");

const orders = new Map(); // id -> { id, amount, currency, receipt, payments: [] }
const log = [];

const json = (res, code, body, extra = {}) => {
  res.writeHead(code, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
};
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};
const readBody = (req) =>
  new Promise((r) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => r(d ? JSON.parse(d) : {}));
  });

async function sendWebhook(order, payment) {
  const body = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: payment.id, order_id: order.id, amount: order.amount, currency: order.currency, method: "upi", status: "captured" } } },
  });
  const sig = createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
  const r = await fetch(`${BACKEND}/v1/payments/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": sig, "x-razorpay-event-id": `evt_stub_${payment.id}` },
    body,
  });
  log.push({ at: new Date().toISOString(), kind: "webhook", status: r.status, body: await r.json().catch(() => null) });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === "OPTIONS") return json(res, 204, {}, cors);

    // Razorpay Orders API: POST /v1/orders
    if (req.method === "POST" && url.pathname === "/v1/orders") {
      const b = await readBody(req);
      const id = `order_stub_${randomBytes(6).toString("hex")}`;
      const order = { id, amount: b.amount, currency: b.currency, receipt: b.receipt, status: "created", payments: [] };
      orders.set(id, order);
      log.push({ at: new Date().toISOString(), kind: "order", id, amount: b.amount, receipt: b.receipt });
      return json(res, 200, { id, amount: b.amount, currency: b.currency, receipt: b.receipt, status: "created" });
    }
    // GET /v1/orders/:id/payments (reconcile)
    const m = /^\/v1\/orders\/([^/]+)\/payments$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      const o = orders.get(m[1]);
      return json(res, o ? 200 : 404, { items: o ? o.payments : [] });
    }

    // GET /v1/payments/:id (provider verify)
    const mPay = /^\/v1\/payments\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && mPay) {
      for (const o of orders.values()) {
        const p = o.payments.find((pay) => pay.id === mPay[1]);
        if (p) {
          return json(res, 200, {
            id: p.id,
            entity: "payment",
            order_id: o.id,
            amount: p.amount,
            currency: p.currency,
            status: p.status,
            method: p.method || "upi",
          });
        }
      }
      return json(res, 404, { error: "payment not found" });
    }

    // Stub checkout "bank": the customer completes (or declines) a payment.
    if (req.method === "POST" && url.pathname === "/stub/pay") {
      const b = await readBody(req);
      const o = orders.get(b.order_id);
      if (!o) return json(res, 404, { error: "unknown order" }, cors);
      if (b.outcome === "decline") {
        log.push({ at: new Date().toISOString(), kind: "declined", order: o.id });
        return json(res, 200, { declined: true, error: { description: "Stub bank declined this payment." } }, cors);
      }
      const payment = { id: `pay_stub_${randomBytes(6).toString("hex")}`, amount: o.amount, currency: o.currency, status: "captured", method: "upi" };
      o.payments.push(payment);
      const signature = createHmac("sha256", KEY_SECRET).update(`${o.id}|${payment.id}`).digest("hex");
      log.push({ at: new Date().toISOString(), kind: "captured", order: o.id, payment: payment.id });
      if (b.webhook) setTimeout(() => sendWebhook(o, payment).catch((e) => log.push({ kind: "webhook-error", e: String(e) })), Number(b.webhookDelayMs || 0));
      return json(res, 200, { razorpay_order_id: o.id, razorpay_payment_id: payment.id, razorpay_signature: signature }, cors);
    }

    if (url.pathname === "/stub/log") return json(res, 200, { orders: [...orders.values()].map(({ payments, ...o }) => ({ ...o, payments: payments.length })), log }, cors);
    return json(res, 404, { error: "not found" });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`stub gateway on http://127.0.0.1:${PORT}`));
