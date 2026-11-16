import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.resolve(__dirname, "../../.env") });
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Assignment } from "../models/Assignment.js";
import { signSessionToken } from "../lib/jwt-session.js";

async function main() {
  await connectMongo();

  // Find booking ZA-MV9B6F10 or latest booking
  let booking = await Booking.findOne({ bookingId: "ZA-MV9B6F10" });
  if (!booking) {
    booking = await Booking.findOne().sort({ createdAt: -1 });
    console.log("Booking ZA-MV9B6F10 not found, using latest:", booking?.bookingId);
  } else {
    console.log("Found booking:", booking.bookingId, "Status:", booking.status);
  }

  if (!booking) {
    console.error("No bookings in database.");
    process.exit(1);
  }

  const bookingId = booking.bookingId;
  const customerUid = booking.customerUid;
  const partnerUid = "partner-priya-01";

  // Check assignment
  let assignment = await Assignment.findOne({ bookingId });
  console.log("Current assignment:", assignment?.assignmentId, "Status:", assignment?.status);

  // Generate tokens
  const partnerToken = signSessionToken({
    uid: partnerUid,
    phone: "+919876543210",
    role: "PARTNER",
    displayName: "Priya Sharma",
  }, 3600);

  const customerToken = signSessionToken({
    uid: customerUid,
    phone: "+919999999999",
    role: "CUSTOMER",
    displayName: (booking.address as { label?: string })?.label ?? "Customer",
  }, 3600);

  // 1. Partner accept (if in ASSIGNED status)
  if (assignment?.status === "ASSIGNED") {
    console.log("Accepting assignment via partner API...");
    const acceptRes = await fetch(`http://localhost:4000/v1/partner/jobs/${bookingId}/accept`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${partnerToken}`,
        "Content-Type": "application/json",
      },
    });
    console.log("Accept response:", await acceptRes.json());
  }

  // 2. Transition to EN_ROUTE
  console.log("Updating status to EN_ROUTE via partner API...");
  const statusRes = await fetch(`http://localhost:4000/v1/partner/jobs/${bookingId}/status`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${partnerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      status: "EN_ROUTE",
      note: "Partner Priya Sharma en route on scooter with equipment kit",
    }),
  });
  console.log("Status response:", await statusRes.json());

  // 3. Post location coordinates
  console.log("Sending live location update...");
  const locRes = await fetch(`http://localhost:4000/v1/partner/location`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${partnerToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      bookingId,
      latitude: 28.4744,
      longitude: 77.5040,
      accuracyMetres: 8,
    }),
  });
  console.log("Location response:", await locRes.json());

  // 4. Verify tracking from customer perspective
  console.log("Verifying customer tracking endpoint...");
  const trackRes = await fetch(`http://localhost:4000/v1/bookings/${bookingId}/tracking`, {
    headers: {
      "Authorization": `Bearer ${customerToken}`,
    },
  });
  const trackData = await trackRes.json();
  console.log("Customer tracking response:", JSON.stringify(trackData, null, 2));

  process.exit(0);
}

main().catch((err) => {
  console.error("Error running advance script:", err);
  process.exit(1);
});
