// Run from repo root with Metro on localhost:8081 and local MongoDB (override port via REVIEW_MONGO_PORT):
// ./node_modules/.bin/tsx docs/engineering/evidence/checkout-independent-review/verify.mjs
// Characterization: assertions pin observed failures as well as working paths.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { evaluate, launch } from "../admin-console-2026-11-19/cdp.mjs";

const dbName = `zoassist_checkout_review_${randomUUID().replaceAll("-", "")}`;
const mongoPort = Number(process.env.REVIEW_MONGO_PORT ?? 27017);
assert.ok(Number.isInteger(mongoPort) && mongoPort > 0 && mongoPort < 65536);
Object.assign(process.env, {
  NODE_ENV: "test",
  ZOASSIST_TEST_MODE: "true", // prevent the shared IP rate limiter masking these isolated requests
  MONGODB_URI: `mongodb://127.0.0.1:${mongoPort}/${dbName}?serverSelectionTimeoutMS=5000`,
  MONGODB_DB_NAME: dbName,
  JWT_SECRET: randomUUID() + randomUUID(),
  QUOTE_SECRET: randomUUID() + randomUUID(),
  RAZORPAY_KEY_ID: "",
  RAZORPAY_KEY_SECRET: "",
  FRONTEND_URL: "http://localhost:8081",
  FIREBASE_ADMIN_PROJECT_ID: "",
  FIREBASE_ADMIN_CLIENT_EMAIL: "",
  FIREBASE_ADMIN_PRIVATE_KEY: "",
});
const root = "../../../../apps/backend/src";
const { createApp } = await import(`${root}/app.ts`);
const { connectMongo } = await import(`${root}/lib/mongodb.ts`);
const { signSessionToken } = await import(`${root}/lib/jwt-session.ts`);
const { signQuote } = await import(`${root}/lib/quote-token.ts`);
const { Booking } = await import(`${root}/models/Booking.ts`);
const { Assignment } = await import(`${root}/models/Assignment.ts`);
const { IdempotencyRecord } = await import(`${root}/models/IdempotencyRecord.ts`);
const { AvailabilitySlot, ServiceDefinition, TaskOption } = await import(`${root}/models/Catalogue.ts`);
const { ServiceArea } = await import(`${root}/models/ServiceArea.ts`);
const { sweepExpiredPendingBookings } = await import(`${root}/services/partner-assignment.ts`);

const app = createApp();
let traffic = [];
const api = createServer((req, res) => {
  if (req.method !== "OPTIONS") traffic.push({ method: req.method, path: req.url, res });
  app(req, res);
});
let chrome;
let profile;
const proof = (scenario, detail) => console.log(JSON.stringify({ scenario, ...detail }));
const area = { cityId: "review-area", name: "Checkout QA", displayName: "Checkout QA", state: "Kerala",
  isActive: true, serviceIds: ["cleaning-regular"], boundingBox: { swLat: 10, neLat: 11, swLng: 76, neLng: 77 } };
const address = { id: "review-address", label: "Home", flatOrHouse: "1", locality: "QA", city: "QA",
  state: "Kerala", pinCode: "680001", latitude: 10.5, longitude: 76.5 };
const auth = (uid) => signSessionToken({ uid, role: "CUSTOMER", phone: "+919800000001" });
const appOrigin = "http://localhost:8081";

try {
  await connectMongo();
  await Promise.all([Booking.init(), IdempotencyRecord.init(), AvailabilitySlot.init()]);
  await ServiceArea.create(area);
  await ServiceDefinition.create({ slug: "cleaning-regular", categoryId: "cleaning", name: "Fixture cleaning",
    operationalStatus: "ACTIVE", isActive: true, isDraftOnly: false });
  const option = await TaskOption.create({ serviceId: "cleaning-regular", name: "Standard", unitPaise: 14900, optionType: "size" });
  const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const slot = await AvailabilitySlot.create({
    serviceAreaId: area.cityId, date, windowStart: "10:00", windowEnd: "11:00", capacity: 30,
  });
  const items = [{ serviceId: "cleaning-regular", taskOptionId: String(option._id), qty: 1, addOnIds: [] }];
  const slotId = String(slot._id);
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const origin = `http://127.0.0.1:${api.address().port}`;
  async function request(route, { uid = "review-api", body, key } = {}) {
    const response = await fetch(`${origin}/v1${route}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${auth(uid)}`, "content-type": "application/json",
        ...(key ? { "x-idempotency-key": key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() };
  }
  async function bookingBody(uid, expired = false) {
    const quote = await request("/quotes", { uid, body: {
      items, serviceAreaId: area.cityId, latitude: address.latitude, longitude: address.longitude,
    } });
    assert.equal(quote.status, 200, JSON.stringify(quote));
    const q = quote.json.data;
    const tokenPayload = JSON.parse(Buffer.from(q.quoteToken.split(".")[0], "base64url").toString());
    const expiresAt = expired ? new Date(Date.now() - 1_000).toISOString() : q.expiresAt;
    const quoteToken = expired ? signQuote({ ...tokenPayload, expiresAt }) : q.quoteToken;
    return {
      ...q, quoteToken, quoteExpiresAt: expiresAt, address, scheduledDate: date,
      availabilitySlotId: slotId,
      items: q.items.map((item) => ({ ...item, totalPaise: item.subtotalPaise })),
      idempotencyKey: `chk_${quoteToken}`,
    };
  }
  const body = await bookingBody("review-api");
  const attempts = await Promise.all(Array.from({ length: 8 }, () =>
    request("/bookings", { body, key: randomUUID() })));
  assert.equal(await Booking.countDocuments({ customerUid: "review-api" }), 1);
  const winner = attempts.find((r) => r.status === 201)?.json.data.id;
  assert.ok(winner, JSON.stringify(attempts));
  const afterRace = (await AvailabilitySlot.findById(slotId)).bookedCount;
  const changed = await request("/bookings", { body: { ...body, specialInstructions: "Different" }, key: randomUUID() });
  assert.equal(changed.json.data.id, winner);
  const sameHeader = randomUUID();
  await request("/bookings", { body, key: sameHeader });
  const replayWithSameHeader = await request("/bookings", { body, key: sameHeader });
  assert.ok([200, 409].includes(replayWithSameHeader.status));
  const mismatch = await request("/bookings", { body: { ...body, specialInstructions: "Different" }, key: sameHeader });
  assert.equal(mismatch.status, 422);
  const crossCustomer = await request("/bookings", { uid: "review-other", body, key: sameHeader });
  // Neither idempotency layer returns the first customer's booking.
  assert.equal(crossCustomer.status, 403);
  const expired = await request("/bookings", { body: await bookingBody("review-expired", true),
    uid: "review-expired", key: randomUUID() });
  assert.equal(expired.status, 409);
  const fail = await request("/payments/orders", { body: { bookingId: winner } });
  assert.equal(fail.status, 503);
  assert.equal(fail.json.code, "PAYMENT_GATEWAY_NOT_CONFIGURED");
  assert.equal(await Assignment.countDocuments(), 0);
  proof("authenticated API, disabled gateway, concurrent checkout", {
    statuses: attempts.map((r) => r.status), bookingCount: 1, seatCount: afterRace,
    changedPayloadStatus: changed.status, changedPayloadReturnedOldBooking: true,
    sameHeaderChangedPayloadStatus: mismatch.status, otherCustomerQuoteStatus: crossCustomer.status,
    expiredQuoteStatus: expired.status, orderStatus: fail.status, assignments: 0,
  });
  await Booking.collection.updateOne({ bookingId: winner }, { $set: { createdAt: new Date(Date.now() - 3600000) } });
  assert.equal(await sweepExpiredPendingBookings(), 1);
  const replay = await request("/bookings", { body, key: randomUUID() });
  const afterSweep = (await AvailabilitySlot.findById(slotId)).bookedCount;
  assert.equal(replay.json.data.status, "CANCELLED");
  assert.equal(afterSweep, afterRace - 1);
  proof("expiry and retry", { afterSweep, replayStatus: replay.status, bookingStatus: replay.json.data.status });

  profile = await mkdtemp(path.join(tmpdir(), "zoassist-checkout-browser-"));
  chrome = await launch({ port: 19349, profileDir: profile });
  await chrome.send("Page.enable");
  await chrome.send("Runtime.enable");
  const dialogs = [];
  let closures = 0;
  let accept = true;
  const suppressedAlerts = [];
  const exceptions = [];
  chrome.on("Runtime.exceptionThrown", (e) => exceptions.push(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text));
  chrome.on("Runtime.consoleAPICalled", (e) => {
    if (e.args[0]?.value === "[Alert.alert] Suppressed repeating alert:") suppressedAlerts.push(e.args[1]?.value);
  });
  chrome.on("Page.javascriptDialogOpening", (e) => {
    dialogs.push({ type: e.type, message: e.message.split("\n")[0] });
    void chrome.send("Page.handleJavaScriptDialog", { accept }).catch(() => {});
  });
  chrome.on("Page.javascriptDialogClosed", () => { closures++; });
  const uid = "review-browser";
  const stores = {
    "zoassist-auth": { uid, phone: "+919800000001", displayName: "QA", role: "CUSTOMER",
      firebaseToken: auth(uid), tokenExpiresAt: Date.now() + 3_600_000 },
    "zoassist-cart": { serviceAreaId: area.cityId, items, specialInstructions: "" },
    "zoassist-checkout": { address, slot: { id: slotId, date, windowStart: "10:00", windowEnd: "11:00",
      isInstant: false, bookingType: "SCHEDULED" } },
    "zoassist-location": { selectedAddress: address, savedAddresses: [address],
      serviceability: { serviceable: true, serviceAreaId: area.cityId }, activeServiceArea: area },
  };
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.origin === ${JSON.stringify(appOrigin)}) {
      const params = new URLSearchParams(location.search);
      if (!sessionStorage.getItem("isolated-qa")) {
        for (const [key, state] of Object.entries(${JSON.stringify(stores)}))
          localStorage.setItem(key, JSON.stringify({state, version: 0}));
        sessionStorage.setItem("isolated-qa", "true");
      }
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (!url.pathname.startsWith("/v1/")) return realFetch(input, options);
        const json = (body) => Promise.resolve(new Response(JSON.stringify(body), {headers: {"Content-Type": "application/json"}}));
        if (params.has("stale") && url.pathname === "/v1/payments/config")
          return json({data: {enabled: true, provider: "razorpay", mode: "test"}});
        if (params.has("noCapture") && url.pathname.startsWith("/v1/payments/reconcile/"))
          return json({reconciled: false, status: "PENDING_PAYMENT", message: "No captured payment found on gateway for this order."});
        return realFetch(${JSON.stringify(origin)} + url.pathname + url.search, options);
      };
    }
  ` });
  const pageText = () => evaluate(chrome, "document.body?.innerText || ''");
  async function waitFor(text) {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const rendered = await pageText().catch(() => "");
      if (rendered.includes(text)) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`Missing "${text}": ${(await pageText()).slice(0, 900)}; ${exceptions.slice(-2).join("; ")}`);
  }
  async function tap(label, count = 1) {
    const box = await evaluate(chrome, `(() => {
      const want = ${JSON.stringify(label)};
      const el = [...document.querySelectorAll('[role=button], button, [tabindex]')]
        .find((b) => b.innerText.trim().startsWith(want)) ??
        [...document.querySelectorAll('div, span')]
          .find((b) => b.childElementCount === 0 && b.innerText.trim() === want);
      if (!el) return null;
      el.scrollIntoView({block: 'center'});
      const r = el.getBoundingClientRect();
      const x = r.x + r.width/2, y = r.y + r.height/2;
      return {x, y, hit: el.contains(document.elementFromPoint(x,y)), disabled: el.getAttribute('aria-disabled')};
    })()`);
    assert.ok(box?.hit, `no hit target for ${label}: ${JSON.stringify(box)}`);
    for (let i = 0; i < count; i++) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await chrome.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: i + 1 });
      }
    }
    return box;
  }
  const posts = (p) => traffic.filter((r) => r.method === "POST" && r.path === `/v1/${p}`).map((r) => r.res.statusCode);
  traffic = [];
  await chrome.send("Page.navigate", { url: `${appOrigin}/checkout/review` });
  await waitFor("Online payment unavailable");
  assert.equal((await tap("Online payment unavailable", 2)).disabled, "true");
  assert.deepEqual(posts("bookings"), []);
  assert.deepEqual(posts("payments/orders"), []);
  assert.deepEqual(dialogs, []);
  proof("Chromium, actual disabled config", { bookingPosts: [], orderPosts: [], dialogs: [] });

  await chrome.send("Page.navigate", { url: `${appOrigin}/checkout/review?stale=1` });
  await waitFor("Confirm & Pay");
  await tap("Confirm & Pay", 2);
  await waitFor("View My Bookings");
  assert.deepEqual(posts("bookings"), [201]);
  assert.deepEqual(posts("payments/orders"), [503]);
  assert.deepEqual(dialogs, []);
  const pending = await Booking.findOne({ customerUid: uid });
  assert.equal(pending?.status, "PENDING_PAYMENT");
  assert.equal(await Assignment.countDocuments(), 0);
  proof("Chromium, injected enabled config, actual order 503", {
    bookingPosts: posts("bookings"), orderPosts: posts("payments/orders"), bookingStatus: pending.status, dialogs: [],
  });
  // The initial document's persisted quote can paint before the mount-time refresh completes.
  // Require a fresh quote request/response before testing the second submit.
  const quoteCount = posts("quotes").length;
  await chrome.send("Page.navigate", { url: `${appOrigin}/checkout/review?stale=2` });
  const quoteDeadline = Date.now() + 10_000;
  while (posts("quotes").length === quoteCount && Date.now() < quoteDeadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(posts("quotes").length, quoteCount + 1);
  await waitFor("Confirm & Pay");
  await tap("Confirm & Pay");
  await waitFor("View My Bookings");
  assert.deepEqual(posts("bookings"), [201, 201]);
  assert.deepEqual(posts("payments/orders"), [503, 503]);
  assert.equal(await Booking.countDocuments({ customerUid: uid, status: "PENDING_PAYMENT" }), 2);
  proof("Chromium, full remount and explicit retry", { bookingPosts: posts("bookings"),
    orderPosts: posts("payments/orders"), pendingBookings: 2 });

  await tap("View My Bookings");
  await waitFor("Fixture cleaning");
  assert.deepEqual(posts("payments/orders"), [503, 503]);
  await chrome.send("Page.navigate", { url: `${appOrigin}/booking/${pending.bookingId}?noCapture=1` });
  await waitFor("Already Paid? Check Status");
  await tap("Already Paid? Check Status");
  const deadline = Date.now() + 10_000;
  while (dialogs.length < 2 && !suppressedAlerts.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(posts("payments/orders"), [503, 503, 503]);
  assert.equal(dialogs[0]?.type, "confirm");
  assert.ok(dialogs[1]?.type === "alert" || suppressedAlerts.includes("Online payment isn't available"));
  proof("Chromium booking details, injected no-capture response, native browser OK", {
    orderPosts: posts("payments/orders"), dialogs, suppressedAlerts, assignments: await Assignment.countDocuments(),
  });
  // The confirm handler holds a 100 ms global lock. Reload the document to test the other
  // browser choice independently, without relying on that clock.
  accept = false;
  const dialogCount = dialogs.length;
  const closureCount = closures;
  await chrome.send("Page.navigate", { url: `${appOrigin}/booking/${pending.bookingId}?noCapture=2` });
  await waitFor("Already Paid? Check Status");
  await tap("Already Paid? Check Status");
  const cancelDeadline = Date.now() + 10_000;
  while (closures === closureCount && Date.now() < cancelDeadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(dialogs.slice(dialogCount).map((d) => d.type), ["confirm"]);
  assert.equal(closures, closureCount + 1);
  assert.deepEqual(posts("payments/orders"), [503, 503, 503]);
  proof("Chromium booking details, browser Cancel", { orderPosts: posts("payments/orders"), newDialogs: 1 });
} finally {
  if (chrome) {
    const closed = once(chrome.proc, "close");
    chrome.close();
    chrome.proc.kill();
    await closed;
  }
  if (profile) await rm(profile, { recursive: true, force: true });
  if (api.listening) {
    api.close();
    await once(api, "close");
  }
  if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
