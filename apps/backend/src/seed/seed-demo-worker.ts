/**
 * DEMO worker / specialist account for local development (TSK-PAYMENT-WORKER-UX-001, P2).
 *
 *   npm run seed:demo-worker --workspace=apps/backend
 *
 * Creates (or fully resets) one clearly synthetic worker, "Meera (Demo)", with:
 *  - an APPROVED, isDemoAccount profile in Greater Noida on a dedicated demo phone,
 *  - verified synthetic KYC documents (no bank account, so no payout can ever target it),
 *  - the default Mon–Sat 09:00–19:00 schedule,
 *  - one job today (accepted, so the active-job flow and OTP steps can be shown),
 *  - one job tomorrow (assigned),
 *  - four completed past jobs with three published reviews, for history and earnings screens.
 *
 * Safety:
 *  - refuses to run in production or any non-local NODE_ENV, and against any non-loopback
 *    MongoDB host (assertDemoSeedAllowed);
 *  - every record is labelled: ids use the DEMOW prefix, bookings are isTestBooking (excluded from
 *    admin metrics), payment is WAIVED (never PAID), and there are NO Payment or PartnerPayout
 *    records, so demo earnings are simulated and nothing financial is created;
 *  - re-running deletes only DEMOW-prefixed records for the demo worker, then recreates them;
 *  - never approves or modifies any other partner.
 */
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomInt } from "node:crypto";
import { connectMongo } from "../lib/mongodb.js";
import mongoose from "mongoose";
import { DESIGNATED_DEMO_PARTNER_PHONE, isLocalDev, isProduction } from "../lib/env-validator.js";
import { PartnerProfile, Review } from "../models/Other.js";
import { PartnerKyc } from "../models/PartnerKyc.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { WorkerSchedule, WorkerSlotReservation } from "../models/WorkerSlot.js";
import { DeviceSession } from "../models/DeviceSession.js";
import { PartnerPayout } from "../models/Payout.js";
import { getWorkerSchedule } from "../services/worker-slots.js";

export const DEMO_WORKER_UID = "partner-demo-worker";
export const DEMO_PREFIX = "DEMOW";
const DEMO_CUSTOMER_UID = "USR-DEMOW-CUSTOMER";
const AREA = "greater-noida";
const LNG = 77.5035;
const LAT = 28.4745;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Throws unless this is a local development/test runtime pointed at a loopback MongoDB. */
export function assertDemoSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (isProduction()) throw new Error("Refusing to seed the DEMO worker in production.");
  if (!isLocalDev()) {
    throw new Error(`Refusing to seed the DEMO worker: NODE_ENV "${env["NODE_ENV"] ?? ""}" is not a local development environment.`);
  }
  const uri = (env["MONGODB_URI"] ?? "").trim();
  let host = "";
  try {
    host = new URL(uri.replace(/^mongodb(\+srv)?:\/\//, "http://")).hostname;
  } catch {
    host = "";
  }
  if (uri.startsWith("mongodb+srv://") || !LOOPBACK_HOSTS.has(host)) {
    throw new Error("Refusing to seed the DEMO worker: MONGODB_URI must point at a local (loopback) MongoDB.");
  }
}

function dayOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const demoAddress = {
  label: "Home",
  flatOrHouse: "Tower C, 1204 (DEMO)",
  societyOrBuilding: "Demo Greens",
  locality: "Alpha 2",
  city: "Greater Noida",
  state: "Uttar Pradesh",
  pinCode: "201310",
  latitude: LAT + 0.004,
  longitude: LNG + 0.003,
};

const assignedPartner = {
  partnerUid: DEMO_WORKER_UID,
  name: "Meera (Demo)",
  phone: DESIGNATED_DEMO_PARTNER_PHONE,
  rating: null,
  verificationStatus: "APPROVED",
};

interface DemoJob {
  suffix: string;
  dayOffset: number;
  window: [string, string];
  service: { serviceId: string; serviceName: string; taskOptionId: string; taskOptionName: string; unitPaise: number };
  bookingStatus: "PARTNER_ASSIGNED" | "COMPLETED";
  assignmentStatus: "ACCEPTED" | "ASSIGNED" | "COMPLETED";
  review?: { rating: number; text: string };
}

const SERVICES = {
  regular: { serviceId: "cleaning-regular", serviceName: "Home Cleaning Regular", taskOptionId: "demo-opt-regular", taskOptionName: "Standard 1-hour clean", unitPaise: 14900 },
  bathroom: { serviceId: "cleaning-bathroom", serviceName: "Bathroom Deep Clean", taskOptionId: "demo-opt-bath", taskOptionName: "2 bathrooms", unitPaise: 34900 },
  utensils: { serviceId: "utensil-washing", serviceName: "Utensil Washing", taskOptionId: "demo-opt-utensil", taskOptionName: "Sink full", unitPaise: 12900 },
};

const JOBS: DemoJob[] = [
  { suffix: "TODAY", dayOffset: 0, window: ["16:00", "17:00"], service: SERVICES.regular, bookingStatus: "PARTNER_ASSIGNED", assignmentStatus: "ACCEPTED" },
  { suffix: "TOMORROW", dayOffset: 1, window: ["10:00", "12:00"], service: SERVICES.bathroom, bookingStatus: "PARTNER_ASSIGNED", assignmentStatus: "ASSIGNED" },
  { suffix: "HIST1", dayOffset: -1, window: ["09:00", "10:00"], service: SERVICES.regular, bookingStatus: "COMPLETED", assignmentStatus: "COMPLETED", review: { rating: 5, text: "Quick and very thorough. (Demo review)" } },
  { suffix: "HIST2", dayOffset: -3, window: ["11:00", "13:00"], service: SERVICES.bathroom, bookingStatus: "COMPLETED", assignmentStatus: "COMPLETED", review: { rating: 4, text: "Good work, arrived on time. (Demo review)" } },
  { suffix: "HIST3", dayOffset: -6, window: ["14:00", "15:00"], service: SERVICES.utensils, bookingStatus: "COMPLETED", assignmentStatus: "COMPLETED", review: { rating: 5, text: "Spotless kitchen! (Demo review)" } },
  { suffix: "HIST4", dayOffset: -9, window: ["09:00", "10:00"], service: SERVICES.regular, bookingStatus: "COMPLETED", assignmentStatus: "COMPLETED" },
];

export interface DemoWorkerSeedResult {
  partnerUid: string;
  phone: string;
  bookings: Array<{ bookingId: string; status: string; date: string; startOtp: string | null; endOtp: string | null }>;
}

/** Deletes only the demo worker's DEMOW-prefixed records. Never touches other partners. */
export async function resetDemoWorker(): Promise<void> {
  const bookingIdRe = new RegExp(`^BK-${DEMO_PREFIX}-`);
  await Promise.all([
    Booking.deleteMany({ bookingId: bookingIdRe }),
    Assignment.deleteMany({ $or: [{ assignmentId: new RegExp(`^ASG-${DEMO_PREFIX}-`) }, { bookingId: bookingIdRe }] }),
    Review.deleteMany({ bookingId: bookingIdRe }),
    WorkerSlotReservation.deleteMany({ partnerUid: DEMO_WORKER_UID }),
    WorkerSchedule.deleteMany({ partnerUid: DEMO_WORKER_UID }),
    PartnerKyc.deleteMany({ partnerUid: DEMO_WORKER_UID }),
    DeviceSession.deleteMany({ userId: DEMO_WORKER_UID }),
    // Defence in depth: payout generation excludes test bookings, but never leave one behind.
    PartnerPayout.deleteMany({ partnerUid: DEMO_WORKER_UID }),
  ]);
}

export async function seedDemoWorker(opts: { quiet?: boolean } = {}): Promise<DemoWorkerSeedResult> {
  assertDemoSeedAllowed();
  const log = (msg: string) => {
    if (!opts.quiet) console.log(msg);
  };

  await resetDemoWorker();

  await PartnerProfile.findOneAndUpdate(
    { uid: DEMO_WORKER_UID },
    {
      $set: {
        uid: DEMO_WORKER_UID,
        fullName: "Meera (Demo)",
        phone: DESIGNATED_DEMO_PARTNER_PHONE,
        primaryService: "cleaning-regular",
        gender: "FEMALE",
        zones: [AREA],
        serviceAreaId: AREA,
        skills: ["cleaning-regular", "cleaning-bathroom", "utensil-washing", "general-housekeeping"],
        verificationStatus: "APPROVED",
        reviewerUid: "seed-demo-worker",
        reviewedAt: new Date(),
        reviewNote: "DEMO account seeded for local development. Not a real person.",
        experienceYears: 3,
        bio: "Synthetic demo specialist for showing the ZoAssist worker app.",
        location: { type: "Point", coordinates: [LNG, LAT] },
        locationUpdatedAt: new Date(),
        // On duty with today's accepted job, so the dashboard shows the active-job flow.
        isOnline: true,
        dutyState: "BUSY",
        availabilityStatus: "ON_DUTY",
        lastOnlineAt: new Date(),
        isDemoAccount: true,
        rating: null,
        reviewCount: 0,
        completedBookings: 0,
      },
    },
    { upsert: true, returnDocument: "after" },
  );

  await PartnerKyc.create({
    partnerUid: DEMO_WORKER_UID,
    onboardingStep: "ONBOARDED",
    documents: [
      { documentType: "AADHAAR", documentNumber: "XXXX XXXX 0001 (DEMO)", documentUrl: "https://example.invalid/demo/aadhaar.png", status: "VERIFIED" },
      { documentType: "POLICE_VERIFICATION", documentNumber: "DEMO-PV-0001", documentUrl: "https://example.invalid/demo/police.png", status: "VERIFIED" },
    ],
  } as any);

  await getWorkerSchedule(DEMO_WORKER_UID);

  const result: DemoWorkerSeedResult = { partnerUid: DEMO_WORKER_UID, phone: DESIGNATED_DEMO_PARTNER_PHONE, bookings: [] };
  let todayAssignmentId: string | null = null;

  for (const job of JOBS) {
    const bookingId = `BK-${DEMO_PREFIX}-${job.suffix}`;
    const assignmentId = `ASG-${DEMO_PREFIX}-${job.suffix}`;
    const date = dayOffset(job.dayOffset);
    const done = job.bookingStatus === "COMPLETED";
    const fee = 1900;
    const subtotal = job.service.unitPaise;
    const startOtp = done ? null : String(randomInt(1000, 10000));
    const endOtp = done ? null : String(randomInt(1000, 10000));
    const start = new Date(`${date}T${job.window[0]}:00+05:30`);
    const end = new Date(`${date}T${job.window[1]}:00+05:30`);

    await Booking.create({
      bookingId,
      quoteId: `QUOTE-${DEMO_PREFIX}-${job.suffix}`,
      customerUid: DEMO_CUSTOMER_UID,
      serviceAreaId: AREA,
      items: [{ ...job.service, qty: 1, totalPaise: subtotal, addOns: [] }],
      address: demoAddress,
      location: { type: "Point", coordinates: [demoAddress.longitude, demoAddress.latitude] },
      scheduledDate: date,
      scheduledWindowStart: job.window[0],
      scheduledWindowEnd: job.window[1],
      availabilitySlotId: `slot-${DEMO_PREFIX}-${job.suffix}`,
      bookingType: "SCHEDULED",
      subtotalPaise: subtotal,
      discountPaise: 0,
      serviceFeePaise: fee,
      totalPaise: subtotal + fee,
      currency: "INR",
      status: job.bookingStatus,
      // Demo money is simulated: WAIVED (never PAID), no Payment record, excluded from metrics.
      paymentStatus: "WAIVED",
      waivedAmountPaise: subtotal + fee,
      amountPaidPaise: 0,
      isTestBooking: true,
      assignedPartner,
      startOtp,
      endOtp,
      ...(done ? { startedAt: start, completedAt: end } : {}),
      specialInstructions: "DEMO booking for the worker app walkthrough.",
    } as any);

    await Assignment.create({
      assignmentId,
      bookingId,
      partnerUid: DEMO_WORKER_UID,
      status: job.assignmentStatus,
      statusHistory: [{ status: job.assignmentStatus, changedBy: "seed-demo-worker", changedAt: new Date(), note: "DEMO" }],
    } as any);
    if (job.assignmentStatus === "ACCEPTED") todayAssignmentId = assignmentId;

    if (job.review) {
      await Review.create({ bookingId, customerUid: DEMO_CUSTOMER_UID, rating: job.review.rating, text: job.review.text, isPublished: true } as any);
    }
    result.bookings.push({ bookingId, status: job.bookingStatus, date, startOtp, endOtp });
  }

  await PartnerProfile.updateOne({ uid: DEMO_WORKER_UID }, { $set: { activeAssignment: todayAssignmentId } });

  log(`DEMO worker ready: ${DEMO_WORKER_UID} (${DESIGNATED_DEMO_PARTNER_PHONE})`);
  for (const b of result.bookings) {
    log(`  ${b.bookingId.padEnd(20)} ${b.status.padEnd(17)} ${b.date}${b.startOtp ? `  start code ${b.startOtp} · end code ${b.endOtp}` : ""}`);
  }
  return result;
}

// CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  (async () => {
    try {
      assertDemoSeedAllowed();
      await connectMongo();
      console.log(`Seeding DEMO worker into database "${mongoose.connection.name}" …`);
      await seedDemoWorker();
      console.log("\nLog in at the worker app (http://localhost:8082) with phone 90000 00001.");
      console.log("The demo login needs ZOASSIST_TEST_MODE=true; see docs/engineering/local-demo-accounts.md.");
      await mongoose.disconnect();
      process.exit(0);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  })();
}
