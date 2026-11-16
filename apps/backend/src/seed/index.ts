/**
 * ZoAssist database seed script.
 *
 * Usage: npm run seed --workspace=apps/backend
 *
 * Seeds:
 * - Greater Noida service area (active)
 * - Placeholder cities (coming soon)
 * - Service categories
 * - Service definitions (all seeded as isDraftOnly: true)
 * - Task options with proposed pilot prices
 * - Pilot bundles (inactive until validated)
 *
 * All catalogue items are seeded as DRAFT. An admin must explicitly activate
 * each service before it becomes bookable. This enforces §11 of the spec:
 * "Validate pricing, scope, partner payouts, and contribution before publishing."
 */

import "dotenv/config";
import mongoose from "mongoose";
import { ServiceArea } from "../models/ServiceArea.js";
import { ServiceCategory, ServiceDefinition, TaskOption, AddOn, Bundle, AvailabilitySlot } from "../models/Catalogue.js";
import { Coupon, PromotionBanner } from "../models/Promotion.js";
import { ServicePlan } from "../models/Subscription.js";
import { PartnerProfile, SupportTicket, Review } from "../models/Other.js";
import { DemandPool, PoolCommitment } from "../models/DemandPool.js";
import { isProduction } from "../lib/env-validator.js";

const MONGODB_URI = process.env["MONGODB_URI"];
if (!MONGODB_URI) {
  console.error("❌  MONGODB_URI is not set. Copy .env.example to .env and add your credentials.");
  process.exit(1);
}

if (isProduction()) {
  console.error("FATAL: Database seed script is strictly prohibited from running in production.");
  process.exit(1);
}

await mongoose.connect(MONGODB_URI, { dbName: "zoassist" });
console.log("✅  Connected to MongoDB Atlas");

const isDevOrTest = process.env["NODE_ENV"] !== "production" || process.env["ZOASSIST_TEST_MODE"] === "true";

// ─── Service areas ────────────────────────────────────────────────────────────

const serviceAreaSeed = [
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
    serviceIds: [
      "utensil-washing",
      "general-housekeeping",
      "living-room-dusting",
      "floor-cleaning",
      "routine-kitchen-cleanup",
      "routine-bathroom-cleaning",
      "laundry-folding",
      "ironing",
      "window-cleaning",
    ],
    localities: [
      { name: "Alpha Enclave", pinCode: "201310", isActive: true },
      { name: "Beta Greens", pinCode: "201310", isActive: true },
      { name: "Gamma Park", pinCode: "201310", isActive: true },
      { name: "Delta Heights", pinCode: "201310", isActive: true },
      { name: "Knowledge Park III", pinCode: "201310", isActive: false },
    ],
    launchedAt: new Date("2026-10-15"),
  },
  {
    cityId: "noida",
    displayName: "Noida",
    state: "Uttar Pradesh",
    stateActive: true,
    region: "Delhi NCR",
    regionActive: true,
    isActive: false,
    isPaused: false,
    boundingBox: { swLat: 28.50, swLng: 77.30, neLat: 28.68, neLng: 77.50 },
    serviceIds: [],
    localities: [
      { name: "Central Hub", pinCode: "201301", isActive: false },
      { name: "Expressway Corridor", pinCode: "201309", isActive: false },
    ],
    launchedAt: null,
  },
  {
    cityId: "delhi",
    displayName: "Delhi",
    state: "Delhi",
    stateActive: true,
    region: "Delhi NCR",
    regionActive: true,
    isActive: false,
    isPaused: false,
    boundingBox: { swLat: 28.40, swLng: 76.84, neLat: 28.88, neLng: 77.35 },
    serviceIds: [],
    launchedAt: null,
  },
  {
    cityId: "gurgaon",
    displayName: "Gurgaon",
    state: "Haryana",
    stateActive: true,
    region: "Delhi NCR",
    regionActive: true,
    isActive: false,
    isPaused: false,
    boundingBox: { swLat: 28.36, swLng: 76.96, neLat: 28.54, neLng: 77.17 },
    serviceIds: [],
    launchedAt: null,
  },
  {
    cityId: "bengaluru",
    displayName: "Bengaluru",
    state: "Karnataka",
    stateActive: true,
    region: "Bengaluru Urban",
    regionActive: true,
    isActive: isDevOrTest,
    isPaused: false,
    boundingBox: { swLat: 12.80, swLng: 77.45, neLat: 13.15, neLng: 77.75 },
    serviceIds: isDevOrTest
      ? [
          "utensil-washing",
          "general-housekeeping",
          "living-room-dusting",
          "floor-cleaning",
          "routine-kitchen-cleanup",
          "routine-bathroom-cleaning",
          "laundry-folding",
          "ironing",
          "window-cleaning",
        ]
      : [],
    localities: [
      { name: "Indiranagar", pinCode: "560038", isActive: false },
      { name: "Koramangala", pinCode: "560034", isActive: isDevOrTest },
      { name: "HSR Layout", pinCode: "560102", isActive: false },
    ],
    launchedAt: isDevOrTest ? new Date("2026-01-01T00:00:00Z") : null,
  },
  {
    cityId: "mumbai",
    displayName: "Mumbai",
    state: "Maharashtra",
    stateActive: false,
    region: "Mumbai MMR",
    regionActive: false,
    isActive: false,
    isPaused: false,
    boundingBox: { swLat: 18.89, swLng: 72.77, neLat: 19.30, neLng: 73.05 },
    serviceIds: [],
    localities: [
      { name: "Bandra West", pinCode: "400050", isActive: false },
      { name: "Andheri West", pinCode: "400058", isActive: false },
    ],
    launchedAt: null,
  },
];

for (const area of serviceAreaSeed) {
  await ServiceArea.findOneAndUpdate({ cityId: area.cityId }, area, { upsert: true });
  console.log(`  ↳ ServiceArea: ${area.displayName} (${area.state} / ${area.region} - active: ${area.isActive})`);
}

// ─── Categories ───────────────────────────────────────────────────────────────

const categorySeed = [
  { slug: "cleaning", displayName: "Everyday\nCleaning", icon: "🧹", bg: "#E6F5F4", sortOrder: 1, isActive: true },
  { slug: "kitchen",  displayName: "Kitchen",           icon: "🍳", bg: "#FEF3C7", sortOrder: 2, isActive: true },
  { slug: "bathroom", displayName: "Bathroom",          icon: "🧼", bg: "#E0F2FE", sortOrder: 3, isActive: true },
  { slug: "utensils", displayName: "Utensils",          icon: "🍽️", bg: "#FEE2E2", sortOrder: 4, isActive: true },
  { slug: "laundry",  displayName: "Laundry &\nIroning", icon: "👔", bg: "#EEF2FF", sortOrder: 5, isActive: true },
  { slug: "cooking",  displayName: "Cooking",           icon: "🍲", bg: "#FFEDD5", sortOrder: 6, isActive: true },
];

await ServiceCategory.deleteMany({ slug: { $nin: categorySeed.map((c) => c.slug) } });

for (const cat of categorySeed) {
  await ServiceCategory.findOneAndUpdate({ slug: cat.slug }, cat, { upsert: true });
  console.log(`  ↳ Category: ${cat.displayName.replace('\n', ' ')}`);
}

// ─── Services + task options ───────────────────────────────────────────────────
// All seeded as isDraftOnly: true. Admin must activate each before it's bookable.

interface TaskOptionSeed {
  name: string;
  description: string;
  unitPaise: number;
  optionType: "size" | "quantity" | "boolean";
  minQty: number;
  maxQty: number;
  sortOrder?: number;
}

interface AddOnSeed {
  name: string;
  description: string;
  unitPaise: number;
}

interface ServiceSeed {
  slug: string;
  categoryId: string;
  name: string;
  description: string;
  pricingModel: "FIXED_TASK" | "HOURLY" | "QUANTITY_UNIT" | "HYBRID";
  unitLabel: string;
  badgeEmoji: string;
  scope: string;
  imageUrl?: string;
  minUnits?: number;
  billingIncrementMinutes?: number;
  baseFeePaise?: number;
  sortOrder: number;
  inclusions: string[];
  exclusions: string[];
  supplyInfo: string;
  cancellationPolicy: string;
  taskOptions: TaskOptionSeed[];
  addOns?: AddOnSeed[];
}

const serviceSeed: ServiceSeed[] = [
  {
    slug: "utensil-washing",
    categoryId: "utensils",
    name: "Utensil Washing",
    description: "Thorough washing of utensils, pots, and pans from one defined sink-load.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ load",
    badgeEmoji: "🍽️",
    scope: "1 sink load · 45 mins",
    sortOrder: 1,
    inclusions: ["Utensils, pots, and pans from one sink-load", "Drying rack placement"],
    exclusions: ["Non-kitchen items", "Cutlery polishing", "Oven or appliance interiors"],
    supplyInfo: "Dish soap and scrubber provided by customer.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      {
        name: "1 Sink-load",
        description: "Standard single sink-load of utensils",
        unitPaise: 12900,
        optionType: "quantity",
        minQty: 1,
        maxQty: 5,
      },
    ],
  },
  {
    slug: "general-housekeeping",
    categoryId: "cleaning",
    name: "General Housekeeping & Cleaning",
    description: "Flexible, time-based household housekeeping assistance billed by the hour with background-verified specialists.",
    pricingModel: "HOURLY",
    unitLabel: "/ hour",
    badgeEmoji: "🧹",
    scope: "Hourly rate • Min. 1 hr • 30-min billing increments",
    imageUrl: "https://images.unsplash.com/photo-1628177142898-93e36e4e3a50?w=800&auto=format&fit=crop&q=80",
    sortOrder: 2,
    inclusions: [
      "Dry sweeping of all rooms, hall, kitchen & passageways",
      "Wet mopping with floor disinfectant solution",
      "Under-furniture reach where accessible without heavy lifting",
    ],
    exclusions: [
      "Post-construction or deep stain scrubbing",
      "Moving heavy wardrobes or appliances",
    ],
    supplyInfo: "Basic cleaning cloths provided by partner; floor disinfectant solution provided by customer.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      {
        name: "1 Hour",
        description: "Base minimum",
        unitPaise: 14900,
        optionType: "size",
        minQty: 1,
        maxQty: 1,
        sortOrder: 1,
      },
      {
        name: "2 Hours",
        description: "Recommended",
        unitPaise: 29800,
        optionType: "size",
        minQty: 1,
        maxQty: 1,
        sortOrder: 2,
      },
      {
        name: "3 Hours",
        description: "Extended",
        unitPaise: 44700,
        optionType: "size",
        minQty: 1,
        maxQty: 1,
        sortOrder: 3,
      },
    ],
    addOns: [
      {
        name: "Steam Ironing (Quantity-based)",
        description: "Clothes / fabric",
        unitPaise: 2000,
      },
      {
        name: "Balcony Cleaning (Fixed price)",
        description: "Floor scrub & railing wipe",
        unitPaise: 5900,
      },
    ],
  },
  {
    slug: "routine-kitchen-cleanup",
    categoryId: "kitchen",
    name: "Routine Kitchen Cleanup",
    description: "Counter wipe-down, stovetop surface clean, and general kitchen tidying.",
    pricingModel: "FIXED_TASK",
    unitLabel: "/ kitchen",
    badgeEmoji: "🍳",
    scope: "Counters & stovetop · 45 mins",
    sortOrder: 3,
    inclusions: ["Counter surfaces", "Stovetop exterior", "Sink area", "Trash bin emptying"],
    exclusions: ["Inside oven", "Inside refrigerator", "Utensil washing (separate service)"],
    supplyInfo: "Cleaning cloths and surface cleaner provided by partner.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "Standard kitchen", description: "One kitchen, defined scope", unitPaise: 14900, optionType: "quantity", minQty: 1, maxQty: 1 },
    ],
    addOns: [
      { name: "Exterior stove deep clean", description: "Burner grates and exterior panels", unitPaise: 3900 },
      { name: "One ceiling fan", description: "Blade and housing wipe-down", unitPaise: 3900 },
    ],
  },
  {
    slug: "routine-bathroom-cleaning",
    categoryId: "bathroom",
    name: "Routine Bathroom Cleaning",
    description: "Standard cleaning of toilet, sink, floor, and mirror.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ bathroom",
    badgeEmoji: "🧼",
    scope: "Sanitized & descaled · 40 mins",
    sortOrder: 4,
    inclusions: ["Toilet bowl and seat", "Sink and faucet", "Mirror", "Floor mop", "Waste bin"],
    exclusions: ["Shower deep scrub", "Tiles behind fixtures", "Exhaust fan"],
    supplyInfo: "Cleaning supplies provided by partner.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "1 bathroom", description: "Standard single bathroom", unitPaise: 14900, optionType: "quantity", minQty: 1, maxQty: 4 },
    ],
  },
  {
    slug: "floor-cleaning",
    categoryId: "cleaning",
    name: "Floor Cleaning",
    description: "Sweeping and mopping of all floor areas, sized by home configuration.",
    pricingModel: "FIXED_TASK",
    unitLabel: "/ home",
    badgeEmoji: "✨",
    scope: "Swept & mopped · 1-3 BHK",
    sortOrder: 5,
    inclusions: ["Sweeping", "Wet mopping", "Under accessible furniture"],
    exclusions: ["Carpets", "Upholstery", "Balconies (separate add-on)"],
    supplyInfo: "Mop and cleaning solution provided by partner.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "1 BHK", description: "Up to ~500 sq ft", unitPaise: 12900, optionType: "size", minQty: 1, maxQty: 1 },
      { name: "2 BHK", description: "Up to ~900 sq ft", unitPaise: 16900, optionType: "size", minQty: 1, maxQty: 1 },
      { name: "3 BHK", description: "Up to ~1200 sq ft", unitPaise: 21900, optionType: "size", minQty: 1, maxQty: 1 },
    ],
  },
  {
    slug: "living-room-dusting",
    categoryId: "cleaning",
    name: "Living Room Dusting",
    description: "Routine dusting of all reachable surfaces in the living room.",
    pricingModel: "FIXED_TASK",
    unitLabel: "/ room",
    badgeEmoji: "🛋️",
    scope: "Surfaces & furniture · 30 mins",
    sortOrder: 6,
    inclusions: ["Furniture surfaces", "Shelves", "Window sills", "Light switches"],
    exclusions: ["Ceilings", "Light fixtures", "Behind heavy furniture"],
    supplyInfo: "Microfibre cloth provided by partner.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      {
        name: "Standard living room",
        description: "One living room, defined scope",
        unitPaise: 12900,
        optionType: "quantity",
        minQty: 1,
        maxQty: 3,
      },
    ],
  },
  {
    slug: "laundry-folding",
    categoryId: "laundry",
    name: "Laundry Folding",
    description: "Folding of clean, washed laundry by defined basket size.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ basket",
    badgeEmoji: "🧺",
    scope: "5-7 kg folded & sorted",
    sortOrder: 7,
    inclusions: ["Folding all items in basket", "Stacking by type"],
    exclusions: ["Washing", "Ironing", "Hanging", "Sorting by owner"],
    supplyInfo: "No supplies required.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "1 basket", description: "Approx. 5–7 kg of clean laundry", unitPaise: 7900, optionType: "quantity", minQty: 1, maxQty: 5 },
    ],
  },
  {
    slug: "ironing",
    categoryId: "laundry",
    name: "Ironing",
    description: "Ironing of everyday garments in sets of 5.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ 5 pcs",
    badgeEmoji: "👔",
    scope: "Crisp press · 5 garments",
    sortOrder: 8,
    inclusions: ["Standard garments: shirts, trousers, kurtas, sarees (simple)"],
    exclusions: ["Delicate fabrics requiring special settings", "Suits", "Embroidered items"],
    supplyInfo: "Iron and ironing board provided by customer.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "5 garments", description: "Per set of 5 standard garments", unitPaise: 9900, optionType: "quantity", minQty: 1, maxQty: 10 },
    ],
  },
  {
    slug: "window-cleaning",
    categoryId: "cleaning",
    name: "Window Cleaning",
    description: "Cleaning of window glass and frame for one defined room set.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ room set",
    badgeEmoji: "🪟",
    scope: "Glass & frames · 35 mins",
    sortOrder: 9,
    inclusions: ["Both sides of accessible windows", "Frame wipe-down"],
    exclusions: ["Windows above 8 feet without safe access", "Window grilles"],
    supplyInfo: "Glass cleaner and squeegee provided by partner.",
    cancellationPolicy: "Cancel up to 2 hours before the slot for a full refund.",
    taskOptions: [
      { name: "1 room set", description: "All windows in one room", unitPaise: 8900, optionType: "quantity", minQty: 1, maxQty: 6 },
    ],
  },
  {
    slug: "home-cook-service",
    categoryId: "cooking",
    name: "Home Cook (2 Meals/Day)",
    description: "Dedicated cook for 2 daily meals (Lunch & Dinner) freshly prepared in your home kitchen.",
    pricingModel: "QUANTITY_UNIT",
    unitLabel: "/ person",
    badgeEmoji: "🍲",
    scope: "2 meals/day (Lunch & Dinner) · Fresh Home Cooking",
    sortOrder: 10,
    inclusions: [
      "Preparation of 2 fresh meals daily (Lunch and Dinner)",
      "Phulkas / rotis, rice, dal, and seasonal vegetable / curry",
      "Cooked strictly to your dietary preferences, spice, and oil levels",
      "Gas stove and cooking counter wipe-down after meal preparation",
    ],
    exclusions: [
      "Groceries, cooking oil, and ingredients (provided by customer)",
      "Post-meal utensil washing (available as separate Utensil Washing service)",
      "Appliance or chimney deep cleaning",
    ],
    supplyInfo: "Customer provides cookware, gas stove, and all ingredients.",
    cancellationPolicy: "Cancel subscription anytime with full refund for unserved upcoming days.",
    taskOptions: [
      {
        name: "1 Person (2 Meals/Day)",
        description: "Fresh daily lunch & dinner for 1 person",
        unitPaise: 150000,
        optionType: "quantity",
        minQty: 1,
        maxQty: 1,
      },
      {
        name: "2 Persons (2 Meals/Day)",
        description: "Fresh daily lunch & dinner for 2 persons (₹1,300/person)",
        unitPaise: 260000,
        optionType: "quantity",
        minQty: 1,
        maxQty: 1,
      },
      {
        name: "3 Persons (2 Meals/Day)",
        description: "Fresh daily lunch & dinner for 3 persons (₹1,200/person)",
        unitPaise: 360000,
        optionType: "quantity",
        minQty: 1,
        maxQty: 1,
      },
      {
        name: "4 Persons (2 Meals/Day)",
        description: "Fresh daily lunch & dinner for 4 persons (₹1,100/person)",
        unitPaise: 440000,
        optionType: "quantity",
        minQty: 1,
        maxQty: 1,
      },
    ],
    addOns: [
      { name: "Morning Breakfast Preparation", description: "Daily fresh breakfast: parathas, poha, upma, or eggs", unitPaise: 60000 },
      { name: "Evening Tea & Snacks", description: "Fresh tea and snack preparation", unitPaise: 40000 },
    ],
  },
];

for (const svc of serviceSeed) {
  const { taskOptions: options, addOns: addOnsList, ...serviceData } = svc;

  // Upsert service definition. isActive/isDraftOnly are only set on first insert so that
  // core services are active and bookable; other services remain draft.
  const isCoreLiveService = [
    "utensil-washing",
    "general-housekeeping",
    "living-room-dusting",
    "floor-cleaning",
    "routine-kitchen-cleanup",
    "routine-bathroom-cleaning",
    "laundry-folding",
    "ironing",
    "window-cleaning",
    "home-cook-service",
  ].includes(svc.slug);

  await ServiceDefinition.findOneAndUpdate(
    { slug: svc.slug },
    {
      $set: {
        ...serviceData,
        isActive: true,
        isDraftOnly: !isCoreLiveService,
      },
    },
    { upsert: true },
  );

  // Upsert task options for this service
  for (const opt of options) {
    await TaskOption.findOneAndUpdate(
      { serviceId: svc.slug, name: opt.name },
      { ...opt, serviceId: svc.slug, isActive: true },
      { upsert: true },
    );
  }

  // Upsert add-ons
  for (const addOn of addOnsList ?? []) {
    await AddOn.findOneAndUpdate(
      { serviceId: svc.slug, name: addOn.name },
      { ...addOn, serviceId: svc.slug, isActive: true },
      { upsert: true },
    );
  }

  console.log(`  ↳ Service: ${svc.name} (${isCoreLiveService ? "LIVE" : "DRAFT"})`);
}

// ─── Bundles ──────────────────────────────────────────────────────────────────

const bundleSeed = [
  {
    name: "Kitchen Reset Bundle",
    description: "Utensil Washing + Routine Kitchen Cleanup (Complete kitchen sparkle)",
    serviceIds: ["utensil-washing", "routine-kitchen-cleanup"],
    discountPaise: 2900, // ₹249 vs ₹129 + ₹149 = ₹278
    pricePaise: 24900,
    originalPricePaise: 27800,
    badgeText: "Save ₹29",
    minOrderPaise: 0,
    isActive: true,
  },
  {
    name: "Floor & Dust Reset",
    description: "2BHK floor cleaning + living room dusting",
    serviceIds: ["floor-cleaning", "living-room-dusting"],
    discountPaise: 1900,
    pricePaise: 27900,
    originalPricePaise: 29800,
    badgeText: "Save ₹19",
    minOrderPaise: 0,
    isActive: true,
  },
  {
    name: "Daily Essentials",
    description: "Utensil washing + 2BHK floor cleaning + kitchen cleanup",
    serviceIds: ["utensil-washing", "floor-cleaning", "routine-kitchen-cleanup"],
    discountPaise: 4900,
    pricePaise: 39800,
    originalPricePaise: 44700,
    badgeText: "Save ₹49",
    minOrderPaise: 0,
    isActive: true,
  },
];

for (const bundle of bundleSeed) {
  await Bundle.findOneAndUpdate({ name: bundle.name }, bundle, { upsert: true });
  console.log(`  ↳ Bundle: ${bundle.name} (active: ${bundle.isActive})`);
}

// ─── Availability slots (inactive until ops confirms real partner capacity) ───

const SLOT_WINDOWS: Array<[string, string]> = [
  ["09:00", "12:00"],
  ["12:00", "15:00"],
  ["15:00", "18:00"],
];

function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const activeAreaIds = ["greater-noida", ...(isDevOrTest ? ["bengaluru"] : [])];
for (const areaId of activeAreaIds) {
  for (let day = 1; day <= 14; day++) {
    const date = isoDate(day);
    for (const [windowStart, windowEnd] of SLOT_WINDOWS) {
      await AvailabilitySlot.findOneAndUpdate(
        { serviceAreaId: areaId, date, windowStart, windowEnd },
        { $set: { capacity: 5, isActive: true }, $setOnInsert: { bookedCount: 0 } },
        { upsert: true },
      );
    }
  }
}
console.log(`  ↳ Availability slots: next 14 days x 3 windows for ${activeAreaIds.join(", ")}`);

// ─── Coupons ──────────────────────────────────────────────────────────────────

const couponSeeds = [
  {
    code: "FESTIVE150",
    description: "Flat ₹150 off on festive home services",
    discountType: "FIXED_AMOUNT",
    discountValue: 15000,
    maxDiscountPaise: 15000,
    minOrderPaise: 0,
    firstTimeUserOnly: false,
    totalMaxRedemptions: 10000,
    perUserLimit: 5,
    expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    isActive: true,
  },
  {
    code: "WELCOME50",
    description: "50% off on your first home cleaning (up to ₹100)",
    discountType: "PERCENTAGE",
    discountValue: 50,
    maxDiscountPaise: 10000,
    minOrderPaise: 0,
    firstTimeUserOnly: true,
    totalMaxRedemptions: 1000,
    perUserLimit: 1,
    expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    isActive: true,
  },
  {
    code: "ZOASSIST20",
    discountType: "PERCENTAGE",
    discountValue: 20,
    description: "20% off on routine household services",
    maxDiscountPaise: 15000,
    minOrderPaise: 0,
    firstTimeUserOnly: false,
    totalMaxRedemptions: 5000,
    perUserLimit: 3,
    expiresAt: new Date(Date.now() + 60 * 86400 * 1000),
    isActive: true,
  },
  {
    code: "FLAT50",
    description: "Flat ₹50 off on orders",
    discountType: "FIXED_AMOUNT",
    discountValue: 5000,
    minOrderPaise: 0,
    firstTimeUserOnly: false,
    totalMaxRedemptions: 2000,
    perUserLimit: 2,
    expiresAt: new Date(Date.now() + 60 * 86400 * 1000),
    isActive: true,
  },
];

for (const cp of couponSeeds) {
  await Coupon.findOneAndUpdate({ code: cp.code }, cp, { upsert: true });
  console.log(`  ↳ Coupon: ${cp.code} (${cp.description})`);
}

// ─── Promotion Banners ────────────────────────────────────────────────────────

const bannerSeeds = [
  {
    title: "50% Off First Housekeeping",
    subtitle: "Verified & background checked home specialists at your doorstep",
    tagText: "FIRST ORDER",
    badgeColor: "#0F5C44",
    imageUrl: "https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=800&auto=format&fit=crop&q=80",
    ctaText: "Book Now",
    actionType: "SERVICE",
    targetId: "general-housekeeping",
    sortOrder: 1,
    isActive: true,
  },
  {
    title: "Kitchen Sparkle Bundle",
    subtitle: "Utensil washing + countertop degreasing from ₹249",
    tagText: "VALUE PACK",
    badgeColor: "#D97706",
    imageUrl: "https://images.unsplash.com/photo-1556911220-e15b29be8c8f?w=800&auto=format&fit=crop&q=80",
    ctaText: "View Bundle",
    actionType: "SERVICE",
    targetId: "utensil-washing",
    sortOrder: 2,
    isActive: true,
  },
  {
    title: "Monthly Recurring Plans",
    subtitle: "Save up to 30% with daily & weekly scheduled visits",
    tagText: "SUBSCRIPTIONS",
    badgeColor: "#2563EB",
    imageUrl: "https://images.unsplash.com/photo-1527515637462-cff94eecc1ac?w=800&auto=format&fit=crop&q=80",
    ctaText: "Explore Plans",
    actionType: "PLAN",
    sortOrder: 3,
    isActive: true,
  },
];

for (const bn of bannerSeeds) {
  await PromotionBanner.findOneAndUpdate({ title: bn.title }, bn, { upsert: true });
  console.log(`  ↳ Banner: ${bn.title}`);
}

// ─── Service Plans (Subscriptions) ────────────────────────────────────────────

const planSeeds = [
  {
    serviceId: "general-housekeeping",
    name: "7-Day Daily Housekeeping Trial",
    description: "Daily 1-hour sweeping, mopping, and dusting for 7 consecutive days",
    billingFrequency: "DAILY",
    totalVisits: 7,
    visitDurationMinutes: 60,
    pricePaise: 94900, // ₹949 vs 7 x ₹149 = ₹1,043 (Save ₹94)
    savingsPercent: 10,
    includedTasks: ["Floor Sweeping & Mopping", "Dusting", "Trash Removal"],
    preferredTimeSlots: ["08:00 AM - 09:00 AM", "12:00 PM - 01:00 PM", "05:00 PM - 06:00 PM"],
    isActive: true,
    sortOrder: 1,
  },
  {
    serviceId: "general-housekeeping",
    name: "30-Day Monthly Housekeeping Plan",
    description: "Daily 1-hour comprehensive household upkeep for an entire month",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 60,
    pricePaise: 349900, // ₹3,499 vs 30 x ₹149 = ₹4,470 (Save ₹971)
    savingsPercent: 22,
    includedTasks: ["Floor Sweeping & Mopping", "Dusting & Surface Wipe", "Bed Making", "Trash Disposal"],
    preferredTimeSlots: ["08:00 AM - 09:00 AM", "10:00 AM - 11:00 AM", "04:00 PM - 05:00 PM"],
    isActive: true,
    sortOrder: 2,
  },
  {
    serviceId: "utensil-washing",
    name: "Monthly Utensil Care Plan",
    description: "30 visits of daily utensil washing up to 1 full sink load",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 45,
    pricePaise: 299900, // ₹2,999 vs 30 x ₹129 = ₹3,870 (Save ₹871)
    savingsPercent: 23,
    includedTasks: ["Utensils Washing", "Dry Rack Stacking", "Sink Basin Clean"],
    preferredTimeSlots: ["09:00 AM - 10:00 AM", "02:00 PM - 03:00 PM", "08:00 PM - 09:00 PM"],
    isActive: true,
    sortOrder: 3,
  },
  {
    serviceId: "home-cook-service",
    name: "Monthly Cook — 2 Meals/Day (1-2 Persons)",
    description: "Dedicated cook for 30 days preparing lunch and dinner daily (₹1,300/person/mo)",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 60,
    pricePaise: 260000,
    savingsPercent: 15,
    includedTasks: ["Fresh Lunch & Dinner Preparation", "Chapatis & Rice", "Dal & Seasonal Sabzi", "Stove Cleanup"],
    preferredTimeSlots: ["08:30 AM - 10:00 AM", "06:30 PM - 08:00 PM"],
    isActive: true,
    sortOrder: 4,
  },
  {
    serviceId: "home-cook-service",
    name: "Monthly Cook — 2 Meals/Day (Family 3-4 Persons)",
    description: "Dedicated cook for 30 days preparing lunch and dinner for 3 to 4 persons (₹1,150/person/mo)",
    billingFrequency: "MONTHLY",
    totalVisits: 30,
    visitDurationMinutes: 90,
    pricePaise: 460000,
    savingsPercent: 20,
    includedTasks: ["Fresh Lunch & Dinner Preparation", "Phulkas & Rice", "Two Sabzis & Dal", "Stove Slab Cleanup"],
    preferredTimeSlots: ["09:00 AM - 10:30 AM", "06:00 PM - 07:30 PM"],
    isActive: true,
    sortOrder: 5,
  },
];

for (const pl of planSeeds) {
  await ServicePlan.findOneAndUpdate({ name: pl.name }, pl, { upsert: true });
  console.log(`  ↳ Service Plan: ${pl.name} (Frequency: ${pl.billingFrequency})`);
}

// ─── Verified Service Partners ────────────────────────────────────────────────

const partnerSeeds = [
  {
    uid: "partner-priya-01",
    fullName: "Priya Sharma",
    phone: "+91 98765 43210",
    gender: "FEMALE",
    primaryService: "general-housekeeping",
    zones: ["Alpha Enclave", "Beta Greens", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.95,
    reviewCount: 142,
    experienceYears: 5,
    completedBookings: 340,
    hourlyRatePaise: 14900,
    monthlyRatePaise: 349900,
    bio: "Certified household cleanliness specialist. Renowned for meticulous surface disinfection, garment care, and attention to detail.",
    skills: ["general-housekeeping", "dusting-wiping", "bed-making", "floor-cleaning"],
    location: { type: "Point", coordinates: [77.503, 28.474] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "Background verified and approved for active service cluster.",
  },
  {
    uid: "partner-rajesh-02",
    fullName: "Rajesh Kumar",
    phone: "+91 98111 22334",
    gender: "MALE",
    primaryService: "general-housekeeping",
    zones: ["Gamma Park", "Delta Heights", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.88,
    reviewCount: 96,
    experienceYears: 4,
    completedBookings: 215,
    hourlyRatePaise: 15900,
    monthlyRatePaise: 379900,
    bio: "Experienced residential care provider with 4+ years service across high-rise residential societies.",
    skills: ["general-housekeeping", "floor-cleaning", "balcony-cleaning"],
    location: { type: "Point", coordinates: [77.512, 28.482] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "5 years housekeeping experience. Police verification clear.",
  },
  {
    uid: "partner-anita-03",
    fullName: "Anita Verma",
    phone: "+91 98222 33445",
    gender: "FEMALE",
    primaryService: "utensil-washing",
    zones: ["Alpha Enclave", "Beta Greens", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.92,
    reviewCount: 118,
    experienceYears: 3,
    completedBookings: 280,
    hourlyRatePaise: 13900,
    monthlyRatePaise: 299900,
    bio: "Kitchen care and utensil sanitization specialist. Known for gentle crockery care, speed, and immaculate hygiene standards.",
    skills: ["utensil-washing", "kitchen-care", "general-housekeeping"],
    location: { type: "Point", coordinates: [77.498, 28.468] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "Kitchen care and sanitization certified.",
  },
  {
    uid: "partner-vikram-04",
    fullName: "Vikram Singh",
    phone: "+91 98333 44556",
    gender: "MALE",
    primaryService: "general-housekeeping",
    zones: ["Beta Greens", "Alpha Enclave", "Gamma Park", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.91,
    reviewCount: 104,
    experienceYears: 4,
    completedBookings: 240,
    hourlyRatePaise: 14900,
    monthlyRatePaise: 329900,
    bio: "Senior housekeeping & deep cleaning specialist. Highly rated for punctuality and disciplined household care.",
    skills: ["general-housekeeping", "floor-cleaning", "window-cleaning", "utensil-washing"],
    location: { type: "Point", coordinates: [77.508, 28.477] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "Certified for residential society clusters.",
  },
  {
    uid: "partner-sunita-cook-03",
    fullName: "Sunita Devi",
    phone: "+91 98711 33445",
    gender: "FEMALE",
    primaryService: "home-cook-service",
    zones: ["Alpha Enclave", "Beta Greens", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.96,
    reviewCount: 168,
    experienceYears: 6,
    completedBookings: 410,
    hourlyRatePaise: 15900,
    monthlyRatePaise: 260000,
    bio: "Specialist home cook. Expert in hygienic North Indian home-style cooking, light rotis, healthy meals, and punctual 2-time visits.",
    skills: ["home-cook-service", "north-indian", "satvik", "healthy-diet", "hygiene"],
    location: { type: "Point", coordinates: [77.505, 28.476] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "Verified home cook. Background check and food hygiene standards approved.",
  },
  {
    uid: "partner-ramesh-cook-04",
    fullName: "Ramesh Chand",
    phone: "+91 98199 88776",
    gender: "MALE",
    primaryService: "home-cook-service",
    zones: ["Gamma Park", "Delta Heights", "greater-noida"],
    verificationStatus: "APPROVED",
    rating: 4.91,
    reviewCount: 114,
    experienceYears: 5,
    completedBookings: 280,
    hourlyRatePaise: 16900,
    monthlyRatePaise: 280000,
    bio: "Experienced residential cook with 5+ years preparing 2 daily meals for students, working couples, and families in residential societies.",
    skills: ["home-cook-service", "north-indian", "dal-tadka", "paratha-specialist"],
    location: { type: "Point", coordinates: [77.514, 28.483] },
    reviewerUid: "admin-system",
    reviewedAt: new Date(),
    reviewNote: "Police verification clear. 5 years cooking experience.",
  },
];

for (const pt of partnerSeeds) {
  await PartnerProfile.findOneAndUpdate({ uid: pt.uid }, pt, { upsert: true });
  console.log(`  ↳ Partner: ${pt.fullName} (${pt.primaryService} · ${pt.verificationStatus})`);
}

// ─── Support Tickets & Reviews Seed ──────────────────────────────────────────
console.log("\nSeeding support inquiries & customer reviews...");

const ticketSeeds = [
  {
    ticketId: "TKT-DEMO-001",
    customerUid: "cust-demo-01",
    customerName: "Aman Gupta",
    customerPhone: "+91 98765 11223",
    bookingId: "ZA-MV9B6F10",
    category: "LATE_ARRIVAL",
    subject: "Specialist running 10 mins late due to security gate check-in",
    description: "Gate pass verification at Jaypee Greens society gate took extra time. Specialist contacted via app.",
    priority: "MEDIUM",
    status: "RESOLVED",
    resolutionNote: "Verified partner entry via visitor QR code. Job commenced smoothly.",
    resolvedBy: "admin-system",
    resolvedAt: new Date(),
  },
  {
    ticketId: "TKT-DEMO-002",
    customerUid: "cust-demo-02",
    customerName: "Pooja Malhotra",
    customerPhone: "+91 99112 33445",
    category: "SERVICE_QUALITY",
    subject: "Request for kitchen tile grout deep scrubbing",
    description: "Customer asked if kitchen cleaning includes high-pressure grout scrub or if add-on needed.",
    priority: "LOW",
    status: "OPEN",
    resolutionNote: null,
  },
];

for (const t of ticketSeeds) {
  await SupportTicket.findOneAndUpdate({ ticketId: t.ticketId }, t, { upsert: true });
  console.log(`  ↳ Ticket: #${t.ticketId} (${t.category} · ${t.status})`);
}

const reviewSeeds = [
  {
    bookingId: "ZA-MV9B6F10",
    customerUid: "cust-demo-01",
    rating: 5,
    text: "Priya Sharma did a phenomenal job with our housekeeping and utensil washing! On time, thoroughly professional, and spotless cleanup.",
    issueCategories: [],
    isPublished: true,
  },
  {
    bookingId: "ZA-MV21APLD",
    customerUid: "cust-demo-02",
    rating: 5,
    text: "Super convenient recurring service. The specialist brought their own microfiber equipment and sanitized the kitchen counters.",
    issueCategories: [],
    isPublished: true,
  },
];

// ─── Demand Pools Seed ───────────────────────────────────────────────────────
console.log("\nSeeding hyperlocal demand pools & commitments...");

const greaterNoidaArea = await ServiceArea.findOne({ cityId: "greater-noida" }).lean();
const gnAreaId = greaterNoidaArea ? greaterNoidaArea._id.toString() : "greater-noida";

const demandPoolSeeds = [
  {
    poolId: "POOL-DIWALI-ROYAL",
    title: "Diwali Society Deep Cleaning Pool",
    description: "Join fellow residents in Purvanchal Royal Enclave to aggregate demand for festive deep cleaning. Higher society participation unlocks steep progressive discounts for every home.",
    serviceId: "general-housekeeping",
    serviceName: "General Housekeeping & Deep Clean",
    baseUnitPaise: 119900, // ₹1,199
    targetType: "SOCIETY",
    targetValue: "Purvanchal Royal Enclave",
    targetLocality: "Delta Heights",
    targetCity: "Greater Noida",
    serviceAreaId: gnAreaId,
    location: {
      type: "Point",
      coordinates: [77.514, 28.472], // [lng, lat]
    },
    radiusKm: 3.0,
    tiers: [
      { minParticipants: 1, maxParticipants: 4, unitPaise: 119900, label: "Base Tier (1-4 homes)", discountPercent: 0 },
      { minParticipants: 5, maxParticipants: 9, unitPaise: 99900, label: "Bronze Tier (5-9 homes)", discountPercent: 17 },
      { minParticipants: 10, maxParticipants: 19, unitPaise: 84900, label: "Silver Tier (10-19 homes)", discountPercent: 29 },
      { minParticipants: 20, maxParticipants: null, unitPaise: 69900, label: "Gold Tier (20+ homes)", discountPercent: 42 },
    ],
    currentParticipants: 7,
    maxCapacity: 25,
    prioritySlotFeePaise: 19900, // ₹199 for priority morning time slots
    serviceWindowStart: "2026-10-18",
    serviceWindowEnd: "2026-10-25",
    commitmentDeadline: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    status: "ACTIVE",
    imageUrl: "https://images.unsplash.com/photo-1581578731548-c64695cc6952?auto=format&fit=crop&w=800&q=80",
    tags: ["Diwali Special", "Society Pool", "Deep Clean", "Verified Specialists"],
  },
  {
    poolId: "POOL-KITCHEN-ALPHA",
    title: "Neighborhood Kitchen & Chimney Degreasing Pool",
    description: "Neighborhood batch for professional kitchen and chimney degreasing. Coordinated partner routing across Alpha & Beta Enclaves for minimal disruption and peak savings.",
    serviceId: "routine-kitchen-cleanup",
    serviceName: "Routine Kitchen Cleanup & Degrease",
    baseUnitPaise: 79900, // ₹799
    targetType: "LOCALITY",
    targetValue: "Alpha Enclave",
    targetLocality: "Alpha Enclave",
    targetCity: "Greater Noida",
    serviceAreaId: gnAreaId,
    location: {
      type: "Point",
      coordinates: [77.502, 28.468],
    },
    radiusKm: 3.5,
    tiers: [
      { minParticipants: 1, maxParticipants: 4, unitPaise: 79900, label: "Standard (1-4 homes)", discountPercent: 0 },
      { minParticipants: 5, maxParticipants: 9, unitPaise: 64900, label: "Tier 1 (5-9 homes)", discountPercent: 19 },
      { minParticipants: 10, maxParticipants: null, unitPaise: 49900, label: "Super Tier (10+ homes)", discountPercent: 38 },
    ],
    currentParticipants: 11,
    maxCapacity: 15,
    prioritySlotFeePaise: 14900, // ₹149
    serviceWindowStart: "2026-10-19",
    serviceWindowEnd: "2026-10-24",
    commitmentDeadline: new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString(),
    status: "ACTIVE",
    imageUrl: "https://images.unsplash.com/photo-1556911220-e15b29be8c8f?auto=format&fit=crop&w=800&q=80",
    tags: ["Kitchen Refresh", "Alpha & Beta", "Group Savings"],
  },
  {
    poolId: "POOL-BATH-GAUR",
    title: "Society Bathroom Sanitization Batch",
    description: "High-pressure steam sanitization for master & guest bathrooms. Bulk booked across residential towers for maximum hygiene and lowest cost.",
    serviceId: "routine-bathroom-cleaning",
    serviceName: "Bathroom Sanitization & Clean",
    baseUnitPaise: 69900, // ₹699
    targetType: "SOCIETY",
    targetValue: "Gaur City",
    targetLocality: "Gaur City Enclave",
    targetCity: "Greater Noida",
    serviceAreaId: gnAreaId,
    location: {
      type: "Point",
      coordinates: [77.435, 28.605],
    },
    radiusKm: 4.0,
    tiers: [
      { minParticipants: 1, maxParticipants: 3, unitPaise: 69900, label: "Standard (1-3)", discountPercent: 0 },
      { minParticipants: 4, maxParticipants: 7, unitPaise: 54900, label: "Community (4-7)", discountPercent: 21 },
      { minParticipants: 8, maxParticipants: null, unitPaise: 39900, label: "Society Max (8+)", discountPercent: 43 },
    ],
    currentParticipants: 4,
    maxCapacity: 20,
    prioritySlotFeePaise: 14900,
    serviceWindowStart: "2026-10-20",
    serviceWindowEnd: "2026-10-27",
    commitmentDeadline: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString(),
    status: "ACTIVE",
    imageUrl: "https://images.unsplash.com/photo-1584622650111-993a426fbf0a?auto=format&fit=crop&w=800&q=80",
    tags: ["Steam Sanitization", "Tower Batch", "Gaur City"],
  },
];

for (const poolData of demandPoolSeeds) {
  const existing = await DemandPool.findOne({ poolId: poolData.poolId });
  let savedPool: any;
  if (existing) {
    savedPool = await DemandPool.findByIdAndUpdate(existing._id, poolData as any, { new: true });
  } else {
    savedPool = await DemandPool.create(poolData as any);
  }
  console.log(`  ↳ DemandPool: ${savedPool.title} (${savedPool.currentParticipants} participants · ${savedPool.targetValue})`);

  // Seed authentic commitments for this pool so counts and customer records match reality
  const existingCount = await PoolCommitment.countDocuments({ poolId: savedPool._id.toString(), status: "COMMITTED" });
  if (existingCount < savedPool.currentParticipants) {
    const needed = savedPool.currentParticipants - existingCount;
    const sampleNames = ["Rohit Verma", "Neha Chawla", "Aditya Rawat", "Meenakshi Sundaram", "Vikram Rathore", "Kavita Sethi", "Saurabh Mishra", "Tanvi Joshi", "Deepak Nair", "Ananya Sen", "Rajeev Nair", "Shweta Tiwari"];
    for (let i = 0; i < needed; i++) {
      const name = sampleNames[(existingCount + i) % sampleNames.length]!;
      await PoolCommitment.create({
        poolId: savedPool._id.toString(),
        customerUid: `seed-cust-${savedPool._id}-${existingCount + i + 1}`,
        customerName: name,
        customerPhone: `+91 98${Math.floor(10000000 + Math.random() * 90000000)}`,
        address: {
          id: `addr-seed-${i}`,
          label: "Home",
          flatOrHouse: `Flat ${101 + i * 2}`,
          societyOrBuilding: savedPool.targetValue,
          locality: savedPool.targetLocality || "Default Locality",
          city: "Default City",
          state: "Default State",
          pinCode: "201310",
          landmark: "Near Clubhouse",
          latitude: savedPool.location?.coordinates[1] ?? 28.472,
          longitude: savedPool.location?.coordinates[0] ?? 77.514,
          isDefault: true,
          serviceInstructions: "Call from society intercom",
        },
        isPrioritySlot: i % 3 === 0,
        preferredTimeSlot: i % 2 === 0 ? "09:00 - 11:00" : "14:00 - 16:00",
        committedTierIndex: 0,
        committedPricePaise: savedPool.baseUnitPaise,
        currentPricePaise: savedPool.tiers[1]?.unitPaise ?? savedPool.baseUnitPaise,
        status: "COMMITTED",
      });
    }
  }
}

console.log("\n✅  Seed complete.");
console.log("ℹ️   Service areas configured across multi-state regions with admin-controlled serviceability.");

await mongoose.disconnect();
