import { Router, type Request, type Response } from "express";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { ServiceArea } from "../models/ServiceArea.js";
import { Society } from "../models/Society.js";
import { isInsideBoundingBox } from "@zoassist/shared";
import { z } from "zod";

const router = Router();

// GET /v1/service-areas — all areas (isActive flag included for Coming Soon logic)
router.get("/", async (_req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const areas = await ServiceArea.find({}).sort({ state: 1, region: 1, displayName: 1 }).lean();
  res.json({
    data: areas.map((a) => ({
      id: a._id.toString(),
      cityId: a.cityId,
      displayName: a.displayName,
      state: a.state ?? "Default State",
      stateActive: a.stateActive ?? true,
      region: a.region ?? "Default Region",
      regionActive: a.regionActive ?? true,
      isActive: a.isActive,
      isPaused: a.isPaused,
      boundingBox: a.boundingBox,
      serviceIds: a.serviceIds,
      localities: a.localities ?? [],
      pricingOverrides: a.pricingOverrides ?? [],
      launchedAt: a.launchedAt ?? null,
    })),
  });
});

function cleanLocalityText(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/\bCHI\s+IV\b/gi, "Chi 4")
    .replace(/\bCHI\s+III\b/gi, "Chi 3")
    .replace(/\bCHI\s+II\b/gi, "Chi 2")
    .replace(/\bCHI\s+I\b/gi, "Chi 1")
    .replace(/\bCHI\s+V\b/gi, "Chi 5")
    .replace(/\bBETA\s+I\b/gi, "Beta 1")
    .replace(/\bBETA\s+II\b/gi, "Beta 2")
    .replace(/\bALPHA\s+I\b/gi, "Alpha 1")
    .replace(/\bALPHA\s+II\b/gi, "Alpha 2")
    .replace(/\bGAMMA\s+I\b/gi, "Gamma 1")
    .replace(/\bGAMMA\s+II\b/gi, "Gamma 2")
    .replace(/\bDELTA\s+I\b/gi, "Delta 1")
    .replace(/\bDELTA\s+II\b/gi, "Delta 2")
    .replace(/\bZETA\s+I\b/gi, "Zeta 1")
    .replace(/\bZETA\s+II\b/gi, "Zeta 2")
    .replace(/\bOMEGA\s+I\b/gi, "Omega 1")
    .replace(/\bOMEGA\s+II\b/gi, "Omega 2");

  // Remove "Sector" prefix from named sectors: e.g. "Sector Chi 4" -> "Chi 4"
  s = s.replace(/\bSector\s+(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi|Ecotech|Knowledge\s*Park)\b/gi, "$1");

  // Strip standalone numeric sectors like "Sector 20" if named sector is present
  if (/(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi)\s*\d*/i.test(s)) {
    s = s.replace(/\bSector\s*\d+\b/gi, "");
  }

  return s.replace(/\s+/g, " ").trim();
}

// GET /v1/service-areas/reverse-geocode?lat=&lng=
const reverseGeocodeSchema = z.object({
  lat: z.coerce.number().finite(),
  lng: z.coerce.number().finite(),
});

interface CachedGeocode {
  data: any;
  timestamp: number;
}
export const geocodeCache = new Map<string, CachedGeocode>();
export const GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

router.get("/reverse-geocode", async (req: Request, res: Response): Promise<void> => {
  const parsed = reverseGeocodeSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid lat and lng query parameters." });
    return;
  }
  const { lat, lng } = parsed.data;

  // Check 24-hour in-memory geocode cache
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = geocodeCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < GEOCODE_CACHE_TTL_MS) {
    res.json({ data: cached.data });
    return;
  }

  // 1. Authoritative reverse geocode via Nominatim (server-side, valid User-Agent allowed)
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);

    const nominatimUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&lat=${lat}&lon=${lng}`;
    const nominatimRes = await fetch(nominatimUrl, {
      headers: {
        "User-Agent": "ZoAssist-Universal/2.0 (contact@zoassist.in)",
        "Accept-Language": "en",
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (nominatimRes.ok) {
      const data: any = await nominatimRes.json();
      const a = data.address || {};

      const poi = (data.name || a.building || a.amenity || a.commercial || a.house_name || a.leisure || a.shop || "").trim();
      const road = (a.road || a.pedestrian || a.footway || "").trim();

      // Check residential, neighbourhood or quarter first
      let locality = cleanLocalityText(
        a.residential || a.neighbourhood || a.quarter || a.village || a.suburb || "",
      );

      // Strip any "Sector 20" or numeric sector if named sector is detected
      if (/(Beta|Alpha|Gamma|Delta|Chi|Zeta|Omega|Phi|Pi)/i.test(locality)) {
        locality = locality.replace(/\bSector\s*\d+\b/gi, "").trim();
      }

      let city = (a.city || a.town || a.municipality || a.county || "").trim();
      let state = (a.state || "").trim();

      // If city or state are missing from Nominatim, look up matching ServiceArea spatially before fallback
      if (!city || !state) {
        try {
          await connectMongo();
          const areas = await ServiceArea.find({}).lean();
          const matchedArea = areas.find((sa) =>
            isInsideBoundingBox({ latitude: lat, longitude: lng }, sa.boundingBox),
          );
          if (matchedArea) {
            if (!city) city = matchedArea.displayName || matchedArea.cityId;
            if (!state) state = matchedArea.state;
          }
        } catch {}
      }

      if (city.toLowerCase().includes("greater noida")) {
        city = "Greater Noida";
      }
      city = city || "Selected Area";
      state = state || "";
      let pinCode = (a.postcode || "").replace(/\s/g, "");

      // In Greater Noida, urban sectors use 201310. Normalize obsolete rural codes like 201215 or 201308 to 201310
      if (city === "Greater Noida" && (!pinCode || pinCode === "201215" || pinCode === "201308")) {
        pinCode = "201310";
      }

      let displayTitle = "";
      if (poi && locality && !locality.toLowerCase().includes(poi.toLowerCase())) {
        displayTitle = `${poi}, ${locality}`;
      } else if (poi) {
        displayTitle = poi;
      } else if (locality) {
        displayTitle = locality;
      } else if (road) {
        displayTitle = road;
      } else {
        displayTitle = city || "Selected Area";
      }

      // Build clean address string without Sector 20, Gautam Buddha Nagar, or India
      const parts: string[] = [];
      if (poi) parts.push(poi);
      if (road && road !== poi && !road.toLowerCase().includes("highway") && road !== locality) {
        parts.push(road);
      }
      if (locality && locality !== poi && locality !== road) {
        parts.push(locality);
      }
      if (city && !locality.toLowerCase().includes(city.toLowerCase())) {
        parts.push(city);
      }
      if (state && !city.toLowerCase().includes(state.toLowerCase())) {
        parts.push(state);
      }

      const uniqueParts = parts.filter((v, i, arr) => arr.indexOf(v) === i);
      let fullFormatted = uniqueParts.join(", ");
      if (pinCode) {
        fullFormatted += ` - ${pinCode}`;
      }

      const resData = {
        displayTitle,
        fullFormatted,
        locality: locality || city || "Selected Area",
        city,
        state,
        pinCode,
        latitude: lat,
        longitude: lng,
      };
      geocodeCache.set(cacheKey, { data: resData, timestamp: Date.now() });

      res.json({ data: resData });
      return;
    }
  } catch {
    // Fall through to database spatial match
  }

  // 2. Fallback: match against MongoDB active ServiceAreas & Localities
  try {
    await connectMongo();
    const areas = await ServiceArea.find({}).lean();
    const matchedArea = areas.find((a) =>
      isInsideBoundingBox({ latitude: lat, longitude: lng }, a.boundingBox),
    );

    if (matchedArea) {
      const localityName = cleanLocalityText(matchedArea.localities?.[0]?.name || matchedArea.displayName);
      const pinCode = matchedArea.localities?.[0]?.pinCode || (matchedArea.displayName === "Greater Noida" ? "201310" : "");
      const state = matchedArea.state || "";
      const city = matchedArea.displayName;

      const fallbackData = {
        displayTitle: localityName,
        fullFormatted: `${localityName}, ${city}${state ? `, ${state}` : ""}${pinCode ? ` - ${pinCode}` : ""}`,
        locality: localityName,
        city,
        state,
        pinCode,
        latitude: lat,
        longitude: lng,
      };
      geocodeCache.set(cacheKey, { data: fallbackData, timestamp: Date.now() });

      res.json({ data: fallbackData });
      return;
    }
  } catch {
    // Fall through
  }

  // 3. Fallback descriptor: NEVER return raw coordinates to client
  res.json({
    data: {
      displayTitle: "Selected Location",
      fullFormatted: "Adjust pin or tap to enter address details",
      locality: "Current Area",
      city: "",
      state: "",
      pinCode: "",
      latitude: lat,
      longitude: lng,
    },
  });
});

// GET /v1/service-areas/check?lat=&lng=&locality=&pinCode= — serviceability check
const checkSchema = z.object({
  lat: z.coerce.number().finite(),
  lng: z.coerce.number().finite(),
  locality: z.string().optional(),
  pinCode: z.string().optional(),
});

router.get("/check", async (req: Request, res: Response): Promise<void> => {
  const parsed = checkSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid lat and lng query parameters." });
    return;
  }
  const { lat, lng, locality, pinCode } = parsed.data;

  await connectMongo();
  const areas = await ServiceArea.find({}).lean();
  const matches = areas.filter((a) =>
    isInsideBoundingBox({ latitude: lat, longitude: lng }, a.boundingBox),
  );
  const matched =
    matches.find((a) => a.isActive && !a.isPaused && a.stateActive !== false && a.regionActive !== false) ??
    matches[0];

  if (!matched) {
    res.json({
      data: {
        isServiceable: false,
        comingSoon: true,
        isPaused: false,
        serviceArea: null,
        message:
          "We're working to bring ZoAssist to your neighbourhood. We're not accepting bookings in your area just yet.",
      },
    });
    return;
  }

  const serviceAreaPayload = {
    id: matched._id.toString(),
    cityId: matched.cityId,
    displayName: matched.displayName,
    state: matched.state ?? "Default State",
    stateActive: matched.stateActive ?? true,
    region: matched.region ?? "Default Region",
    regionActive: matched.regionActive ?? true,
    isActive: matched.isActive,
    isPaused: matched.isPaused,
    boundingBox: matched.boundingBox,
    serviceIds: matched.serviceIds,
    localities: matched.localities ?? [],
    pricingOverrides: matched.pricingOverrides ?? [],
    launchedAt: matched.launchedAt ?? null,
  };

  if (matched.isPaused) {
    res.json({
      data: {
        isServiceable: false,
        comingSoon: false,
        isPaused: true,
        serviceArea: serviceAreaPayload,
        state: matched.state,
        region: matched.region,
        stateActive: matched.stateActive ?? true,
        regionActive: matched.regionActive ?? true,
        message: "Bookings are temporarily unavailable in your area.",
      },
    });
    return;
  }

  // State-level admin toggle check
  if (matched.stateActive === false) {
    res.json({
      data: {
        isServiceable: false,
        comingSoon: true,
        isPaused: false,
        serviceArea: serviceAreaPayload,
        state: matched.state,
        region: matched.region,
        stateActive: false,
        regionActive: matched.regionActive ?? true,
        message: `ZoAssist is coming soon to ${matched.state || "your state"}. Service is currently disabled for this state by admin.`,
      },
    });
    return;
  }

  // Region-level admin toggle check
  if (matched.regionActive === false) {
    res.json({
      data: {
        isServiceable: false,
        comingSoon: true,
        isPaused: false,
        serviceArea: serviceAreaPayload,
        state: matched.state,
        region: matched.region,
        stateActive: matched.stateActive ?? true,
        regionActive: false,
        message: `ZoAssist is coming soon to ${matched.region || "your region"}. Service is currently disabled for this region by admin.`,
      },
    });
    return;
  }

  if (!matched.isActive) {
    res.json({
      data: {
        isServiceable: false,
        comingSoon: true,
        isPaused: false,
        serviceArea: serviceAreaPayload,
        state: matched.state,
        region: matched.region,
        stateActive: matched.stateActive ?? true,
        regionActive: matched.regionActive ?? true,
        message: `We're working to bring ZoAssist to ${matched.displayName}. We're not accepting bookings in your area just yet.`,
      },
    });
    return;
  }

  // Check locality-level active / pause rules if specified
  if (locality || pinCode) {
    const localMatch = matched.localities?.find(
      (l) =>
        (locality && l.name.toLowerCase().includes(locality.toLowerCase())) ||
        (pinCode && l.pinCode === pinCode),
    );

    if (localMatch) {
      if (localMatch.isPaused) {
        res.json({
          data: {
            isServiceable: false,
            comingSoon: false,
            isPaused: true,
            serviceArea: serviceAreaPayload,
            message: `Bookings are temporarily unavailable in ${localMatch.name}.`,
          },
        });
        return;
      }

      if (!localMatch.isActive) {
        res.json({
          data: {
            isServiceable: false,
            comingSoon: true,
            isPaused: false,
            serviceArea: serviceAreaPayload,
            message: `ZoAssist is coming soon to ${localMatch.name}. Tell us you're interested!`,
          },
        });
        return;
      }
    }
  }

  res.json({
    data: {
      isServiceable: true,
      comingSoon: false,
      isPaused: false,
      serviceArea: serviceAreaPayload,
      state: matched.state,
      region: matched.region,
      stateActive: matched.stateActive ?? true,
      regionActive: matched.regionActive ?? true,
      message: "",
    },
  });
});

// ─── Gated Society Geofencing & Micro-Community Discovery ─────────────────────

export const DEFAULT_SOCIETIES = [
  {
    societyId: "SOC-ATS-DOLCE",
    name: "ATS Dolce",
    serviceAreaId: "greater-noida",
    locality: "Zeta 1",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    center: { latitude: 28.4985, longitude: 77.5142 },
    boundary: {
      type: "Polygon",
      coordinates: [
        [
          [77.5120, 28.4965],
          [77.5165, 28.4965],
          [77.5165, 28.5005],
          [77.5120, 28.5005],
          [77.5120, 28.4965],
        ],
      ],
    },
    towers: [
      { name: "Tower 1", floors: 24, totalFlats: 96 },
      { name: "Tower 2", floors: 24, totalFlats: 96 },
      { name: "Tower 3", floors: 24, totalFlats: 96 },
      { name: "Tower 4", floors: 24, totalFlats: 96 },
    ],
    gatePassRequired: true,
    gateEntrySystem: "MY_GATE",
    defaultGateInstructions: "Please generate a MyGate visitor entry code for the specialist.",
    clusterTag: "RESIDENTIAL_PREMIUM",
    isActive: true,
  },
  {
    societyId: "SOC-PURVA-WESTEND",
    name: "Purva Westend",
    serviceAreaId: "greater-noida",
    locality: "Chi 4",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    center: { latitude: 28.4682, longitude: 77.5312 },
    boundary: {
      type: "Polygon",
      coordinates: [
        [
          [77.5280, 28.4660],
          [77.5340, 28.4660],
          [77.5340, 28.4710],
          [77.5280, 28.4710],
          [77.5280, 28.4660],
        ],
      ],
    },
    towers: [
      { name: "Block A", floors: 20, totalFlats: 80 },
      { name: "Block B", floors: 20, totalFlats: 80 },
      { name: "Block C", floors: 20, totalFlats: 80 },
    ],
    gatePassRequired: true,
    gateEntrySystem: "NO_BROKER_HOOD",
    defaultGateInstructions: "Approve entry via NoBrokerHood society app upon specialist arrival.",
    clusterTag: "RESIDENTIAL_PREMIUM",
    isActive: true,
  },
  {
    societyId: "SOC-PRESTIGE-SHANTINIKETAN",
    name: "Prestige Shantiniketan",
    serviceAreaId: "greater-noida",
    locality: "Omega 1",
    city: "Greater Noida",
    state: "Uttar Pradesh",
    pinCode: "201310",
    center: { latitude: 28.4820, longitude: 77.5200 },
    boundary: {
      type: "Polygon",
      coordinates: [
        [
          [77.5170, 28.4790],
          [77.5230, 28.4790],
          [77.5230, 28.4850],
          [77.5170, 28.4850],
          [77.5170, 28.4790],
        ],
      ],
    },
    towers: [
      { name: "Tower Crescent 1", floors: 18, totalFlats: 72 },
      { name: "Tower Crescent 2", floors: 18, totalFlats: 72 },
    ],
    gatePassRequired: true,
    gateEntrySystem: "MY_GATE",
    defaultGateInstructions: "Generate a digital visitor pass via society security gate.",
    clusterTag: "RESIDENTIAL_LUXURY",
    isActive: true,
  },
];

export function isPointInPolygon(point: [number, number], polygon: number[][]): boolean {
  const [x, y] = point; // [lng, lat]
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const ptI = polygon[i];
    const ptJ = polygon[j];
    if (!ptI || !ptJ) continue;
    const xi = ptI[0] ?? 0;
    const yi = ptI[1] ?? 0;
    const xj = ptJ[0] ?? 0;
    const yj = ptJ[1] ?? 0;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// GET /v1/service-areas/detect-society?lat=&lng=
const detectSocietySchema = z.object({
  lat: z.coerce.number().finite(),
  lng: z.coerce.number().finite(),
});

router.get("/detect-society", async (req: Request, res: Response): Promise<void> => {
  const parsed = detectSocietySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid lat and lng query parameters." });
    return;
  }
  const { lat, lng } = parsed.data;

  try {
    await connectMongo();
    let matchedSociety = await Society.findOne({
      isActive: true,
      boundary: {
        $geoIntersects: {
          $geometry: {
            type: "Point",
            coordinates: [lng, lat],
          },
        },
      },
    }).lean();

    // Fallback point-in-polygon evaluation across standard societies
    if (!matchedSociety) {
      const allSocieties = await Society.find({ isActive: true }).lean().catch(() => []);
      const candidateList = allSocieties.length > 0 ? allSocieties : DEFAULT_SOCIETIES;

      for (const soc of candidateList) {
        const polyCoords = soc.boundary?.coordinates?.[0];
        if (Array.isArray(polyCoords) && isPointInPolygon([lng, lat], polyCoords as any)) {
          matchedSociety = soc as any;
          break;
        }
      }
    }

    if (matchedSociety) {
      res.json({
        data: {
          insideSociety: true,
          society: {
            societyId: matchedSociety.societyId,
            name: matchedSociety.name,
            locality: matchedSociety.locality,
            city: matchedSociety.city,
            state: matchedSociety.state,
            pinCode: matchedSociety.pinCode,
            towers: matchedSociety.towers ?? [],
            gatePassRequired: matchedSociety.gatePassRequired ?? true,
            gateEntrySystem: matchedSociety.gateEntrySystem ?? "MY_GATE",
            defaultGateInstructions: matchedSociety.defaultGateInstructions ?? "",
            center: matchedSociety.center,
            boundary: matchedSociety.boundary,
          },
        },
      });
      return;
    }

    res.json({
      data: {
        insideSociety: false,
        society: null,
      },
    });
  } catch (err) {
    // Graceful fallback to default in-memory societies
    for (const soc of DEFAULT_SOCIETIES) {
      const polyCoords = soc.boundary.coordinates[0];
      if (polyCoords && isPointInPolygon([lng, lat], polyCoords)) {
        res.json({
          data: {
            insideSociety: true,
            society: soc,
          },
        });
        return;
      }
    }
    res.json({ data: { insideSociety: false, society: null } });
  }
});

// GET /v1/service-areas/societies — search societies by query, area, or locality
router.get("/societies", async (req: Request, res: Response): Promise<void> => {
  const query = typeof req.query.query === "string" ? req.query.query.trim() : "";
  const serviceAreaId = typeof req.query.serviceAreaId === "string" ? req.query.serviceAreaId.trim() : "";

  try {
    await connectMongo();
    const filter: Record<string, any> = { isActive: true };
    if (serviceAreaId) {
      filter.serviceAreaId = serviceAreaId;
    }
    if (query) {
      const sanitizedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { name: { $regex: sanitizedQuery, $options: "i" } },
        { locality: { $regex: sanitizedQuery, $options: "i" } },
      ];
    }

    let societies = await Society.find(filter).sort({ name: 1 }).lean();

    if (societies.length === 0 && (!serviceAreaId || serviceAreaId === "greater-noida")) {
      societies = DEFAULT_SOCIETIES.filter((s) => {
        if (!query) return true;
        const q = query.toLowerCase();
        return s.name.toLowerCase().includes(q) || s.locality.toLowerCase().includes(q);
      }) as any;
    }

    res.json({
      data: societies.map((s) => ({
        societyId: s.societyId,
        name: s.name,
        serviceAreaId: s.serviceAreaId,
        locality: s.locality,
        city: s.city,
        state: s.state,
        pinCode: s.pinCode,
        towers: s.towers ?? [],
        gatePassRequired: s.gatePassRequired ?? true,
        gateEntrySystem: s.gateEntrySystem ?? "MY_GATE",
        defaultGateInstructions: s.defaultGateInstructions ?? "",
        center: s.center,
        boundary: s.boundary,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to search societies." });
  }
});

// GET /v1/service-areas/societies/:societyId — retrieve single society details
router.get("/societies/:societyId", async (req: Request, res: Response): Promise<void> => {
  const societyId = getParam(req, "societyId");
  try {
    await connectMongo();
    let society = await Society.findOne({ societyId, isActive: true }).lean();

    if (!society) {
      society = DEFAULT_SOCIETIES.find((s) => s.societyId === societyId) as any;
    }

    if (!society) {
      res.status(404).json({ error: "Society not found." });
      return;
    }

    res.json({ data: society });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch society details." });
  }
});

// GET /v1/service-areas/:cityId
router.get("/:cityId", async (req: Request, res: Response): Promise<void> => {
  await connectMongo();
  const area = await ServiceArea.findOne({ cityId: getParam(req, "cityId") }).lean();
  if (!area) {
    res.status(404).json({ error: "Service area not found." });
    return;
  }
  res.json({ data: area });
});

export default router;
