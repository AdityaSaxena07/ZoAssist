# ZOASSIST — LOW-LEVEL DESIGN (LLD) [FINAL RECONCILED SPECIFICATION]
**Document Reference:** `ZO-LLD-001`  
**Version:** 1.2.0  
**Authors:** Chief Orchestrator (Agent 1), Code Reviewer (Agent 5), Security Engineer (Agent 10), Integration QA (Agent 8)  
**Status:** **PROPOSED & AWAITING USER APPROVAL AT GATE 3**  
**Date:** 2026-11-14

---

## 1. Unified Environment Boot & Fail-Fast Secrets

### 1.1 `validateBootEnvironment()` (`apps/backend/src/lib/env-validator.ts`)
To eliminate all hardcoded fallbacks and prevent runtime crashes:
```typescript
export function validateBootEnvironment(): void {
  const isProd = process.env["NODE_ENV"] === "production";
  const requiredSecrets: Array<{ key: string; minLen?: number }> = [
    { key: "JWT_SECRET", minLen: 32 },
    { key: "QUOTE_SECRET", minLen: 32 },
    { key: "MONGODB_URI" },
    { key: "RAZORPAY_KEY_ID" },
    { key: "RAZORPAY_KEY_SECRET" },
    { key: "RAZORPAY_WEBHOOK_SECRET" },
  ];

  const missing: string[] = [];
  for (const { key, minLen } of requiredSecrets) {
    const val = process.env[key];
    if (!val || (minLen && val.length < minLen)) {
      missing.push(`${key}${minLen ? ` (min ${minLen} chars)` : ""}`);
    }
  }

  if (missing.length > 0) {
    const msg = `FATAL: Missing or insecure required environment secrets: ${missing.join(", ")}`;
    if (isProd) {
      console.error(msg);
      process.exit(1);
    } else {
      console.warn(`[DEV-WARN] ${msg}`);
    }
  }
}
```

---

## 2. Preserved Authentication Engine with Critical Vulnerability Fixes

### 2.1 Preserved OTP Lifecycle Models (`apps/backend/src/models/OtpSession.ts`)
- Preserved: 60-second cooldown (`COOLDOWN_LIMIT = 60`).
- Preserved: 5 requests per hour limit (`requestCountHour >= 5`).
- Preserved: 3-attempt brute-force lockout.
- Preserved: Salted HMAC code hashing (`hashOtp`).
- Preserved: Multi-device session cap and multi-user household profiles (`resolveUserProfileForPhone`).

### 2.2 Strict Firebase Session Verification (`apps/backend/src/routes/auth.ts`)
Closes both the null `idToken` bypass and the account-takeover vector where `phone_number` claim was missing:
```typescript
const firebaseSessionSchema = z.object({
  phone: z.string().trim().regex(E164_REGEX, "Valid E.164 phone number required"),
  firebaseUid: z.string().min(1),
  idToken: z.string().min(20, "A valid Firebase ID token is required."), // Mandatory
  displayName: z.string().optional(),
  deviceId: z.string().optional(),
  platform: z.enum(["android", "ios", "web", "unknown"]).optional(),
});

router.post("/firebase-session", async (req: Request, res: Response): Promise<void> => {
  const parsed = firebaseSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "idToken and valid phone number are required.", details: parsed.error.flatten() });
    return;
  }

  const { phone, firebaseUid, idToken } = parsed.data;

  if (!firebaseAdminConfigured) {
    if (process.env["NODE_ENV"] === "production") {
      res.status(503).json({ error: "Authentication service unavailable (Firebase Admin unconfigured)." });
      return;
    }
  }

  try {
    const decoded = await getAdminAuth().verifyIdToken(idToken);
    
    // Security Guard: Token must originate from a verified phone credential matching requested phone
    if (!decoded.phone_number || decoded.phone_number !== phone) {
      res.status(401).json({ error: "Token must be from a verified phone authentication matching the requested phone." });
      return;
    }
    if (decoded.uid !== firebaseUid) {
      res.status(401).json({ error: "UID mismatch on verified credentials." });
      return;
    }
  } catch (err: any) {
    res.status(401).json({ error: "Invalid or expired Firebase ID token." });
    return;
  }

  // Resolves profile & issues device session (preserves existing logic)
  const resolved = await resolveUserProfileForPhone({ phone, ... });
  const sessionResult = await issueDeviceSessionAndToken({ ... });
  res.json({ data: { token: sessionResult.token, ... } });
});
```

---

## 3. Cryptographic Quoting with Domain-Aligned Item Hashing

### 3.1 Domain-Aligned `CanonicalItem` & Pipe-Delimited HMAC (`apps/backend/src/lib/quote-token.ts`)
Matches `@zoassist/shared` and mobile checkout review schema:
```typescript
export interface CanonicalItem {
  serviceId: string;
  taskOptionId: string;     // Aligned with domain types
  qty: number;              // Aligned with domain types
  unitPaise: number;        // Aligned with domain types
  addOnIds?: string[];      // Add-ons included to prevent pricing manipulation
}

export function computeItemsHash(items: CanonicalItem[]): string {
  // Sort deterministically
  const sorted = [...items].sort((a, b) =>
    `${a.serviceId}:${a.taskOptionId}`.localeCompare(`${b.serviceId}:${b.taskOptionId}`)
  );
  
  // Construct deterministic canonical pipe string (immune to JSON key-order discrepancies)
  const canonicalParts = sorted.map((i) => {
    const addons = (i.addOnIds ?? []).slice().sort().join(",");
    return `${i.serviceId}:${i.taskOptionId}:${i.qty}:${i.unitPaise}:[${addons}]`;
  });

  return createHash("sha256").update(canonicalParts.join("|")).digest("hex");
}

export function signQuote(payload: {
  quoteId: string;
  serviceAreaId: string;
  customerUid?: string;
  itemsHash: string;
  totalPaise: number;
  expiresAt: string;
}): string {
  const secret = process.env.QUOTE_SECRET!;
  // Pipe-delimited canonical string (no JSON key order ambiguity)
  const canonicalPayload = [
    payload.quoteId,
    payload.serviceAreaId,
    payload.customerUid ?? "",
    payload.itemsHash,
    payload.totalPaise,
    payload.expiresAt,
  ].join("|");

  return createHmac("sha256", secret).update(canonicalPayload).digest("hex");
}
```

---

## 4. Dual-System Payment Engine (Razorpay Invariants)

### 4.1 Models & Enums (`Payment.ts` & `PaymentEvent.ts`)
- `provider`: normalized to `"razorpay"` (lowercase, matching existing model).
- `PaymentEvent.ts` model created with unique index on `eventId`:
```typescript
// apps/backend/src/models/PaymentEvent.ts
import mongoose, { Schema } from "mongoose";

const paymentEventSchema = new Schema({
  eventId: { type: String, required: true, unique: true, index: true },
  provider: { type: String, enum: ["razorpay"], default: "razorpay" },
  eventType: { type: String, required: true },
  providerOrderId: { type: String, required: true, index: true },
  processedAt: { type: Date, default: Date.now },
});

export const PaymentEvent = mongoose.models["PaymentEvent"] || mongoose.model("PaymentEvent", paymentEventSchema);
```

### 4.2 Serializable Capture & Verification (`apps/backend/src/routes/payments.ts`)
Includes BOLA check, amount verification, in-session document query, and cancelled booking guard:
```typescript
router.post("/verify", requireAuth, async (req: AuthRequest, res: Response): Promise<void> => {
  const { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
  const customerUid = req.user!.uid;

  // 1. Signature Check (Outside Transaction)
  if (!verifyRazorpayPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
    res.status(400).json({ error: "Invalid payment signature." });
    return;
  }

  await connectMongo();
  const session = await mongoose.startSession();

  try {
    let alreadyCaptured = false;
    await session.withTransaction(async () => {
      // Serializable In-Session Query with BOLA Check
      const paymentRecord = await Payment.findOne({
        bookingId,
        providerOrderId: razorpayOrderId,
        customerUid,
      }).session(session);

      if (!paymentRecord) {
        throw new Error("ORDER_NOT_FOUND");
      }

      if (paymentRecord.status === "CAPTURED") {
        alreadyCaptured = true;
        return; // Idempotent short-circuit
      }

      const booking = await Booking.findOne({ bookingId }).session(session);
      if (!booking) throw new Error("BOOKING_NOT_FOUND");

      // Amount verification guard
      if (paymentRecord.amountPaise !== booking.totalPaise) {
        throw new Error("AMOUNT_MISMATCH");
      }

      // Guard: Do not revive cancelled or expired bookings
      if (booking.status !== "PENDING_PAYMENT") {
        paymentRecord.status = "CAPTURED";
        paymentRecord.providerPaymentId = razorpayPaymentId;
        await paymentRecord.save({ session });
        throw new Error("BOOKING_NOT_IN_PAYABLE_STATE");
      }

      paymentRecord.status = "CAPTURED";
      paymentRecord.providerPaymentId = razorpayPaymentId;
      await paymentRecord.save({ session });

      booking.status = "CONFIRMED";
      await booking.save({ session });
    });

    if (alreadyCaptured) {
      res.json({ data: { bookingId, status: "CONFIRMED" } });
      return;
    }

    // Asynchronous dispatch outside transaction
    autoAssignPartner(bookingId).catch(() => {});
    res.json({ data: { bookingId, status: "CONFIRMED" } });
  } catch (err: any) {
    if (err.message === "ORDER_NOT_FOUND") {
      res.status(400).json({ error: "Payment order does not match this booking." });
    } else if (err.message === "BOOKING_NOT_IN_PAYABLE_STATE") {
      res.status(409).json({ error: "Booking is no longer in a payable state. Refund will be processed." });
    } else {
      res.status(500).json({ error: "Failed to confirm payment transaction." });
    }
  } finally {
    session.endSession();
  }
});
```

---

## 5. Partner Dispatch & Model Schema Updates

### 5.1 `Assignment.ts` Schema Update (`apps/backend/src/models/Assignment.ts`)
Declare `dispatchRing` and `expiresAt` so Mongoose strict mode does not strip them:
```typescript
const assignmentSchema = new Schema({
  assignmentId: { type: String, required: true, unique: true },
  bookingId: { type: String, required: true, index: true },
  partnerUid: { type: String, required: true, index: true },
  status: { type: String, enum: ["ASSIGNED", "ACCEPTED", "DECLINED", "EXPIRED", "CANCELLED"], default: "ASSIGNED" },
  dispatchRing: { type: Number, default: 1 },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now },
});
```

### 5.2 Atomic Synchronized Partner Assignment (`apps/backend/src/services/partner-assignment.ts`)
```typescript
const session = await mongoose.startSession();
try {
  await session.withTransaction(async () => {
    booking.assignedPartner = {
      partnerUid: p.uid,
      name: p.fullName,
      phone: p.phone,
      rating: p.rating ?? 4.9,
      verificationStatus: "APPROVED",
      assignedAt: new Date(),
    };
    if (booking.status === "CONFIRMED") {
      booking.status = "PARTNER_ASSIGNED";
    }
    await booking.save({ session });

    await Assignment.findOneAndUpdate(
      { bookingId: booking.bookingId, partnerUid: p.uid },
      {
        assignmentId: `ASG-${randomBytes(6).toString("hex").toUpperCase()}`,
        bookingId: booking.bookingId,
        partnerUid: p.uid,
        status: "ASSIGNED",
        dispatchRing: searchRing,
        expiresAt: new Date(Date.now() + 45 * 1000),
        createdAt: new Date(),
      },
      { upsert: true, session }
    );
  });
} finally {
  session.endSession();
}
```
