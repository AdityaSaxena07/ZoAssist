import "dotenv/config";
import mongoose from "mongoose";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Booking } from "../models/Booking.js";
import { Payment } from "../models/Payment.js";
import { Assignment } from "../models/Assignment.js";
import { PartnerProfile, Review } from "../models/Other.js";
import { UserProfile } from "../models/UserProfile.js";
import { AvailabilitySlot } from "../models/Catalogue.js";
import { ServiceArea } from "../models/ServiceArea.js";

function formatDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export async function seedCleanDemoData(options?: { quiet?: boolean }): Promise<void> {
  const log = options?.quiet ? () => {} : console.log;

  const now = new Date();
  const todayStr = formatDate(now);
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const yesterdayStr = formatDate(yesterday);

  // 1. Remove stale or corrupted test bookings
  const deleteResult = await Booking.deleteMany({
    $or: [
      { scheduledDate: { $lt: todayStr }, status: { $nin: ["COMPLETED", "CANCELLED", "REFUNDED"] } },
      { totalPaise: 0, paymentStatus: { $ne: "PASS_COVERED" } },
      { paymentStatus: { $exists: false } },
      { paymentStatus: null },
    ],
  });
  log(`🧹 Cleaned ${deleteResult.deletedCount} stale or invalid bookings.`);

  // Clean up any orphan assignments referencing non-existent bookings (Invariant 5)
  const allAssignments = await Assignment.find({});
  let orphanAssignmentsCleaned = 0;
  for (const asg of allAssignments) {
    const bookingExists = await Booking.exists({ bookingId: asg.bookingId });
    if (!bookingExists) {
      await Assignment.deleteOne({ _id: asg._id });
      orphanAssignmentsCleaned++;
    }
  }
  if (orphanAssignmentsCleaned > 0) {
    log(`🧹 Cleaned ${orphanAssignmentsCleaned} orphan assignments without matching bookings.`);
  }

  // Clean up any orphan payments referencing non-existent bookings (Invariant 4)
  const allPayments = await Payment.find({ status: "CAPTURED" });
  let orphanPaymentsCleaned = 0;
  for (const p of allPayments) {
    if (p.bookingId) {
      const bookingExists = await Booking.exists({ bookingId: p.bookingId });
      if (!bookingExists) {
        await Payment.deleteOne({ _id: p._id });
        orphanPaymentsCleaned++;
      }
    }
  }
  if (orphanPaymentsCleaned > 0) {
    log(`🧹 Cleaned ${orphanPaymentsCleaned} orphan payments without matching bookings.`);
  }

  // Cancel any invalid CONFIRMED bookings without proper payment (Invariant 1)
  await Booking.updateMany(
    { status: "CONFIRMED", paymentStatus: { $nin: ["PAID", "PASS_COVERED"] } },
    { $set: { status: "CANCELLED", paymentStatus: "FAILED" } },
  );

  // Enforce 1:1 partner assignment invariant across all active bookings (Invariant 2)
  const activeStatuses: (
    | "PARTNER_ASSIGNED"
    | "PARTNER_EN_ROUTE"
    | "PARTNER_ARRIVED"
    | "IN_PROGRESS"
  )[] = [
    "PARTNER_ASSIGNED",
    "PARTNER_EN_ROUTE",
    "PARTNER_ARRIVED",
    "IN_PROGRESS",
  ];
  const activeJobs = await Booking.find({
    status: { $in: activeStatuses },
    "assignedPartner.partnerUid": { $ne: null, $exists: true },
  }).sort({ createdAt: -1 });

  const seenPartners = new Set<string>(["partner-rajesh-02"]);
  for (const job of activeJobs) {
    const jobDoc = job as any;
    if (jobDoc.bookingId === "BK-DEMO-INPROGRESS-02") continue;
    const pUid = jobDoc.assignedPartner?.partnerUid;
    if (!pUid) continue;
    if (seenPartners.has(pUid)) {
      // Secondary active job for the same partner violates 1:1 invariant - complete it
      jobDoc.status = "COMPLETED";
      await jobDoc.save();
    } else {
      seenPartners.add(pUid);
    }
  }

  // 2. Realistic customer profile
  const DESIGNATED_DEMO_PHONE = "+919999999999";
  await UserProfile.deleteMany({
    phone: DESIGNATED_DEMO_PHONE,
    uid: { $ne: "USR-DEMO-CUSTOMER" },
  });

  await UserProfile.findOneAndUpdate(
    { uid: "USR-DEMO-CUSTOMER" },
    {
      uid: "USR-DEMO-CUSTOMER",
      displayName: "Aditya Sharma",
      phone: DESIGNATED_DEMO_PHONE,
      profileType: "INDIVIDUAL",
      isPrimaryAccount: true,
      savedAddresses: [
        {
          id: "ADDR-DEMO-01",
          label: "Home",
          flatOrHouse: "Tower B-402",
          societyOrBuilding: "Purvanchal Royal City",
          locality: "Chi V",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          countryCode: "IN",
          latitude: 28.474,
          longitude: 77.503,
          isDefault: true,
          contactName: "Aditya Sharma",
          contactPhone: "+919999999999",
          bookingFor: "SELF",
        },
      ],
    },
    { upsert: true, returnDocument: "after" },
  );
  log("👤 Seeded demo customer profile USR-DEMO-CUSTOMER (+919999999999)");

  // 3. Ensure ServiceArea exists
  await ServiceArea.findOneAndUpdate(
    { cityId: "greater-noida" },
    {
      cityId: "greater-noida",
      displayName: "Greater Noida",
      state: "Uttar Pradesh",
      stateActive: true,
      region: "Delhi NCR",
      regionActive: true,
      isActive: true,
      isPaused: false,
      boundingBox: { swLat: 28.43, swLng: 77.48, neLat: 28.65, neLng: 77.62 },
    },
    { upsert: true },
  );

  // 4. Seed active availability slots for today and next 7 days
  const slotWindows = [
    { start: "08:00", end: "10:00" },
    { start: "10:00", end: "12:00" },
    { start: "12:00", end: "14:00" },
    { start: "14:00", end: "16:00" },
    { start: "16:00", end: "18:00" },
    { start: "18:00", end: "20:00" },
  ];

  const slotMap = new Map<string, string>();
  for (let offset = 0; offset <= 7; offset++) {
    const d = new Date(Date.now() + offset * 24 * 60 * 60 * 1000);
    const dateStr = formatDate(d);
    for (const win of slotWindows) {
      const slot = await AvailabilitySlot.findOneAndUpdate(
        {
          serviceAreaId: "greater-noida",
          date: dateStr,
          windowStart: win.start,
          windowEnd: win.end,
        },
        {
          serviceAreaId: "greater-noida",
          date: dateStr,
          windowStart: win.start,
          windowEnd: win.end,
          capacity: 5,
          isActive: true,
        },
        { upsert: true, returnDocument: "after" },
      );
      if (slot) {
        slotMap.set(`${dateStr}_${win.start}`, slot._id.toString());
      }
    }
  }
  log("📅 Seeded active availability slots for next 7 days in Greater Noida.");

  // 5. Ensure active partner profiles
  const partners = [
    {
      uid: "partner-priya-01",
      fullName: "Priya Sharma",
      phone: "+91 98765 43210",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      rating: 4.95,
    },
    {
      uid: "partner-rajesh-02",
      fullName: "Rajesh Kumar",
      phone: "+91 98111 22334",
      primaryService: "general-housekeeping",
      verificationStatus: "APPROVED",
      rating: 4.88,
    },
    {
      uid: "partner-anita-03",
      fullName: "Anita Verma",
      phone: "+91 98222 33445",
      primaryService: "utensil-washing",
      verificationStatus: "APPROVED",
      rating: 4.92,
    },
  ];

  for (const p of partners) {
    await PartnerProfile.findOneAndUpdate(
      { uid: p.uid },
      {
        uid: p.uid,
        fullName: p.fullName,
        phone: p.phone,
        primaryService: p.primaryService,
        verificationStatus: p.verificationStatus,
        rating: p.rating,
        isOnline: true,
        availabilityStatus: "ONLINE",
      },
      { upsert: true },
    );
  }

  // 6. Seed 3 realistic bookings enforcing 1:1 partner assignment invariant
  const demoAddress = {
    label: "Home",
    flatOrHouse: "Tower B-402",
    societyOrBuilding: "Purvanchal Royal City",
    locality: "Chi V",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    latitude: 28.474,
    longitude: 77.503,
    contactName: "Aditya Sharma",
    contactPhone: "+919999999999",
    bookingFor: "SELF" as const,
  };

  const demoLocation = {
    type: "Point" as const,
    coordinates: [77.503, 28.474],
  };

  // Booking 1: CONFIRMED for today + 2 hours (House Cleaning, ₹299 = 29900 paise)
  const b1StartHour = Math.min(Math.max(now.getHours() + 2, 8), 18);
  const b1EndHour = b1StartHour + 2;
  const b1WindowStart = `${String(b1StartHour).padStart(2, "0")}:00`;
  const b1WindowEnd = `${String(b1EndHour).padStart(2, "0")}:00`;
  const b1SlotId = slotMap.get(`${todayStr}_${b1WindowStart}`) || new mongoose.Types.ObjectId().toString();

  await Booking.findOneAndUpdate(
    { bookingId: "BK-DEMO-CONFIRMED-01" },
    {
      bookingId: "BK-DEMO-CONFIRMED-01",
      quoteId: "QUOTE-DEMO-CONFIRMED-01",
      customerUid: "USR-DEMO-CUSTOMER",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "House Cleaning",
          taskOptionId: "opt-clean-standard",
          taskOptionName: "Standard Clean",
          qty: 1,
          unitPaise: 25000,
          totalPaise: 25000,
          addOns: [],
        },
      ],
      address: demoAddress,
      location: demoLocation,
      scheduledDate: todayStr,
      scheduledWindowStart: b1WindowStart,
      scheduledWindowEnd: b1WindowEnd,
      availabilitySlotId: b1SlotId,
      subtotalPaise: 25000,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: 29900,
      currency: "INR",
      status: "CONFIRMED",
      paymentStatus: "PAID",
      paymentId: "PAY-DEMO-01",
      amountPaidPaise: 29900,
      assignedPartner: {
        partnerUid: "partner-priya-01",
        name: "Priya Sharma",
        phone: "+91 98765 43210",
        rating: 4.95,
        verificationStatus: "VERIFIED",
      },
      startOtp: "6381",
      endOtp: "9142",
    },
    { upsert: true },
  );

  await Payment.findOneAndUpdate(
    { bookingId: "BK-DEMO-CONFIRMED-01" },
    {
      bookingId: "BK-DEMO-CONFIRMED-01",
      customerUid: "USR-DEMO-CUSTOMER",
      provider: "razorpay",
      providerOrderId: "order_demo_confirmed_01",
      providerPaymentId: "pay_demo_confirmed_01",
      gatewayPaymentId: "pay_demo_confirmed_01",
      method: "upi",
      amountPaise: 29900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
    },
    { upsert: true },
  );

  await Assignment.findOneAndUpdate(
    { bookingId: "BK-DEMO-CONFIRMED-01" },
    {
      assignmentId: "ASG-DEMO-01",
      bookingId: "BK-DEMO-CONFIRMED-01",
      partnerUid: "partner-priya-01",
      status: "ASSIGNED",
    },
    { upsert: true },
  );

  // Booking 2: IN_PROGRESS with partner checked in via dual-OTP
  const b2SlotId = slotMap.get(`${todayStr}_10:00`) || new mongoose.Types.ObjectId().toString();

  await Booking.findOneAndUpdate(
    { bookingId: "BK-DEMO-INPROGRESS-02" },
    {
      bookingId: "BK-DEMO-INPROGRESS-02",
      quoteId: "QUOTE-DEMO-INPROGRESS-02",
      customerUid: "USR-DEMO-CUSTOMER",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "general-housekeeping",
          serviceName: "Deep Cleaning Specialist",
          taskOptionId: "opt-deep-clean",
          taskOptionName: "2 BHK Deep Cleaning",
          qty: 1,
          unitPaise: 30000,
          totalPaise: 30000,
          addOns: [],
        },
      ],
      address: demoAddress,
      location: demoLocation,
      scheduledDate: todayStr,
      scheduledWindowStart: "10:00",
      scheduledWindowEnd: "12:00",
      availabilitySlotId: b2SlotId,
      subtotalPaise: 30000,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: 34900,
      currency: "INR",
      status: "IN_PROGRESS",
      paymentStatus: "PAID",
      paymentId: "PAY-DEMO-02",
      amountPaidPaise: 34900,
      assignedPartner: {
        partnerUid: "partner-rajesh-02",
        name: "Rajesh Kumar",
        phone: "+91 98111 22334",
        rating: 4.88,
        verificationStatus: "VERIFIED",
      },
      startOtp: "4821",
      endOtp: "7392",
      startedAt: new Date(Date.now() - 30 * 60 * 1000),
    },
    { upsert: true },
  );

  await Payment.findOneAndUpdate(
    { bookingId: "BK-DEMO-INPROGRESS-02" },
    {
      bookingId: "BK-DEMO-INPROGRESS-02",
      customerUid: "USR-DEMO-CUSTOMER",
      provider: "razorpay",
      providerOrderId: "order_demo_inprogress_02",
      providerPaymentId: "pay_demo_inprogress_02",
      gatewayPaymentId: "pay_demo_inprogress_02",
      method: "card",
      amountPaise: 34900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
    },
    { upsert: true },
  );

  await Assignment.findOneAndUpdate(
    { bookingId: "BK-DEMO-INPROGRESS-02" },
    {
      assignmentId: "ASG-DEMO-02",
      bookingId: "BK-DEMO-INPROGRESS-02",
      partnerUid: "partner-rajesh-02",
      status: "IN_PROGRESS",
    },
    { upsert: true },
  );

  // Booking 3: COMPLETED yesterday with 5-star review
  const b3SlotId = slotMap.get(`${yesterdayStr}_14:00`) || new mongoose.Types.ObjectId().toString();

  await Booking.findOneAndUpdate(
    { bookingId: "BK-DEMO-COMPLETED-03" },
    {
      bookingId: "BK-DEMO-COMPLETED-03",
      quoteId: "QUOTE-DEMO-COMPLETED-03",
      customerUid: "USR-DEMO-CUSTOMER",
      serviceAreaId: "greater-noida",
      items: [
        {
          serviceId: "utensil-washing",
          serviceName: "Utensil Washing Care",
          taskOptionId: "opt-utensil-daily",
          taskOptionName: "Sink Full Care",
          qty: 1,
          unitPaise: 25000,
          totalPaise: 25000,
          addOns: [],
        },
      ],
      address: demoAddress,
      location: demoLocation,
      scheduledDate: yesterdayStr,
      scheduledWindowStart: "14:00",
      scheduledWindowEnd: "16:00",
      availabilitySlotId: b3SlotId,
      subtotalPaise: 25000,
      discountPaise: 0,
      serviceFeePaise: 4900,
      totalPaise: 29900,
      currency: "INR",
      status: "COMPLETED",
      paymentStatus: "PAID",
      paymentId: "PAY-DEMO-03",
      amountPaidPaise: 29900,
      assignedPartner: {
        partnerUid: "partner-anita-03",
        name: "Anita Verma",
        phone: "+91 98222 33445",
        rating: 4.92,
        verificationStatus: "VERIFIED",
      },
      startOtp: "1234",
      endOtp: "5678",
      startedAt: new Date(Date.now() - 26 * 60 * 60 * 1000),
      completedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    },
    { upsert: true },
  );

  await Payment.findOneAndUpdate(
    { bookingId: "BK-DEMO-COMPLETED-03" },
    {
      bookingId: "BK-DEMO-COMPLETED-03",
      customerUid: "USR-DEMO-CUSTOMER",
      provider: "razorpay",
      providerOrderId: "order_demo_completed_03",
      providerPaymentId: "pay_demo_completed_03",
      gatewayPaymentId: "pay_demo_completed_03",
      method: "upi",
      amountPaise: 29900,
      currency: "INR",
      status: "CAPTURED",
      refundStatus: "NONE",
    },
    { upsert: true },
  );

  await Review.findOneAndUpdate(
    { bookingId: "BK-DEMO-COMPLETED-03" },
    {
      bookingId: "BK-DEMO-COMPLETED-03",
      customerUid: "USR-DEMO-CUSTOMER",
      rating: 5,
      text: "Super clean utensils and wonderful punctuality! Very professional.",
      isPublished: true,
    },
    { upsert: true },
  );

  await Assignment.findOneAndUpdate(
    { bookingId: "BK-DEMO-COMPLETED-03" },
    {
      assignmentId: "ASG-DEMO-03",
      bookingId: "BK-DEMO-COMPLETED-03",
      partnerUid: "partner-anita-03",
      status: "COMPLETED",
    },
    { upsert: true },
  );

  log("✅ Seeded 3 clean demo bookings (CONFIRMED, IN_PROGRESS, COMPLETED) with 1:1 partner assignment.");
}

// CLI direct execution
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  (async () => {
    try {
      const uri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist";
      await mongoose.connect(uri);
      console.log("Connected to MongoDB for clean demo seeding.");
      await seedCleanDemoData();
      await mongoose.disconnect();
      console.log("Clean demo seeding completed successfully.");
      process.exit(0);
    } catch (err) {
      console.error("Error during clean demo seeding:", err);
      process.exit(1);
    }
  })();
}
