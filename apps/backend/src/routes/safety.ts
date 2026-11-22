/**
 * Customer & Specialist Safety Routes.
 * Implements emergency incident ingestion and telemetry (TSK-SAF-001 / TSK-SAF-002).
 *
 * Invariant: Emergency incident reporting must NEVER fail closed due to missing or
 * expired authentication tokens. The native dialer intent has already been dispatched
 * on the client; this route accepts telemetry and persists an incident record for
 * operations triage regardless of network quality or auth state.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { randomBytes } from "crypto";
import { SafetyIncident, type ISafetyIncident } from "../models/SafetyIncident.js";
import { Booking } from "../models/Booking.js";
import { AuditLog } from "../models/AuditLog.js";
import { connectMongo } from "../lib/mongodb.js";
import { getParam } from "../lib/params.js";
import { dispatchLifecycleNotification } from "../lib/notification-service.js";

export const safetyRouter = Router();

const reportIncidentSchema = z.object({
  bookingId: z.string().optional().nullable(),
  source: z.enum(["CUSTOMER_APP", "PARTNER_APP", "WEB", "MANUAL"]).default("CUSTOMER_APP"),
  initiatorRole: z.enum(["CUSTOMER", "PARTNER", "ANONYMOUS"]).optional(),
  triggeredAt: z.string().optional(),
  timestamp: z.string().optional(),
  dialerTarget: z.string().default("112"),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  currentCoordinates: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    })
    .optional(),
  batteryLevel: z.number().min(0).max(100).optional().nullable(),
  accuracyMetres: z.number().min(0).optional().nullable(),
  metadata: z.record(z.any()).optional(),
});

function generateIncidentId(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randomSuffix = randomBytes(4).toString("hex").toUpperCase();
  return `INC-${dateStr}-${randomSuffix}`;
}

async function handleReportIncident(req: Request, res: Response): Promise<void> {
  try {
    await connectMongo();

    const parseResult = reportIncidentSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        error: "Invalid safety incident payload.",
        details: parseResult.error.flatten(),
      });
      return;
    }

    const payload = parseResult.data;
    const incidentId = generateIncidentId();

    // Decode reporter if token provided, but NEVER reject if missing
    let reporterUid: string | null = null;
    let reporterRole: "CUSTOMER" | "PARTNER" | "ANONYMOUS" = "ANONYMOUS";

    const authHeader = req.headers["authorization"];
    if (authHeader && authHeader.startsWith("Bearer ")) {
      try {
        const token = authHeader.slice(7).trim();
        const parts = token.split(".");
        if (parts.length === 3 && parts[1]) {
          const decoded = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
          reporterUid = decoded.uid || decoded.sub || decoded.partnerUid || null;
          if (decoded.role === "PARTNER" || decoded.partnerUid) {
            reporterRole = "PARTNER";
          } else if (reporterUid) {
            reporterRole = "CUSTOMER";
          }
        }
      } catch {
        // Auth decode failure must never abort emergency telemetry
      }
    }

    if (payload.initiatorRole) {
      reporterRole = payload.initiatorRole;
    } else if (payload.source === "PARTNER_APP") {
      reporterRole = "PARTNER";
    } else if (payload.source === "CUSTOMER_APP" && !reporterUid) {
      reporterRole = "CUSTOMER";
    }

    // Resolve coordinates from direct lat/lng or currentCoordinates object
    const lat = payload.currentCoordinates?.latitude ?? payload.latitude;
    const lng = payload.currentCoordinates?.longitude ?? payload.longitude;
    const hasCoordinates = typeof lat === "number" && typeof lng === "number";
    const telemetryMissing = !hasCoordinates || !payload.bookingId;

    let bookingDetails: any = null;
    if (payload.bookingId) {
      try {
        bookingDetails = await Booking.findOne({ bookingId: payload.bookingId }).lean();
        if (bookingDetails && !reporterUid && bookingDetails.customerUid) {
          reporterUid = bookingDetails.customerUid;
        }
      } catch {
        // Ignore booking lookup failures during incident reporting
      }
    }

    const dateInput = payload.timestamp || payload.triggeredAt;
    const parsedDate = dateInput ? new Date(dateInput) : null;
    const triggeredAtDate =
      parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate : new Date();

    const incident: ISafetyIncident = await SafetyIncident.create({
      incidentId,
      bookingId: payload.bookingId ?? null,
      reporterUid,
      reporterRole,
      severity: "P0",
      status: "REPORTED",
      source: payload.source,
      dialerTarget: payload.dialerTarget || "112",
      triggeredAt: triggeredAtDate,
      location: hasCoordinates
        ? {
            latitude: lat!,
            longitude: lng!,
            accuracyMetres: payload.accuracyMetres ?? null,
          }
        : null,
      telemetryMissing,
      metadata: {
        ...(payload.metadata || {}),
        batteryLevel: payload.batteryLevel ?? payload.metadata?.batteryLevel ?? null,
        userAgent: req.headers["user-agent"] || null,
        clientIp: req.ip || req.headers["x-forwarded-for"] || null,
        bookingStatus: bookingDetails?.status || null,
        serviceAreaId: bookingDetails?.serviceAreaId || null,
      },
      timeline: [
        {
          action: "REPORTED",
          performedBy: reporterUid ? `${reporterRole}:${reporterUid}` : `${reporterRole}:UNKNOWN`,
          timestamp: new Date(),
          notes: `Emergency incident triggered from ${payload.source}. Target: ${payload.dialerTarget || "112"}.${telemetryMissing ? " [WARNING: Incomplete telemetry]" : ""}`,
        },
      ],
      targetResponseSeconds: 300,
    });

    // Fire audit record
    await AuditLog.create({
      adminUid: "SYSTEM",
      adminEmail: "safety-system@zoassist.internal",
      action: "SAFETY_INCIDENT_REPORTED",
      entityType: "SAFETY_INCIDENT",
      entityId: incidentId,
      details: {
        bookingId: payload.bookingId,
        severity: "P0",
        source: payload.source,
        telemetryMissing,
      },
      ip: String(req.ip || "internal"),
    }).catch(() => {
      // Non-blocking
    });

    if (reporterUid) {
      dispatchLifecycleNotification({
        type: "SAFETY_ALERT",
        recipientUid: reporterUid,
        bookingId: payload.bookingId ?? undefined,
        customTitle: "Emergency SOS Alert Recorded",
        customBody: `Emergency incident ${incidentId} has been logged. Our safety operations team has been notified.`,
        data: { incidentId },
      });
    }

    res.status(201).json({
      success: true,
      data: {
        incidentId: incident.incidentId,
        status: incident.status,
        severity: incident.severity,
        targetResponseSeconds: incident.targetResponseSeconds,
        triggeredAt: incident.triggeredAt,
        createdAt: incident.createdAt,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      error: "Internal server error logging safety incident.",
      message: err?.message,
    });
  }
}

// POST /v1/safety/incident & POST /v1/safety/sos — ingest safety emergency telemetry (Master Spec 20.1)
safetyRouter.post("/incident", handleReportIncident);
safetyRouter.post("/sos", handleReportIncident);

// GET /v1/safety/incident/:incidentId — check status of reported incident
safetyRouter.get("/incident/:incidentId", async (req: Request, res: Response): Promise<void> => {
  try {
    await connectMongo();
    const incidentId = getParam(req, "incidentId");
    const incident = await SafetyIncident.findOne({ incidentId }).lean();
    if (!incident) {
      res.status(404).json({ error: "Safety incident not found." });
      return;
    }

    res.json({
      data: {
        incidentId: incident.incidentId,
        status: incident.status,
        severity: incident.severity,
        triggeredAt: incident.triggeredAt,
        acknowledgedAt: incident.acknowledgedAt,
        resolvedAt: incident.resolvedAt,
        targetResponseSeconds: incident.targetResponseSeconds,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to fetch safety incident.", message: err?.message });
  }
});
