/**
 * Central, fail-closed authorization policy for every /v1/admin route.
 *
 * Several admin handlers were registered with only the blanket `requireAdminAuth`, so any
 * authenticated admin role — including READONLY_ANALYST — could change prices, delete service
 * areas, revoke sessions or rewrite booking state. This table assigns a permission to every
 * method + path. Requests that match no rule are refused unless the role holds `admin:all`,
 * so a newly added route cannot become reachable by every role by accident.
 *
 * Per-handler `requireAdminPermission(...)` checks remain in place; this policy is the floor.
 */
import type { Request, Response, NextFunction } from "express";
import { hasAdminPermission, type AdminPermission, type AdminRequest } from "./admin.js";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface AdminRouteRule {
  method: Method;
  /** Express-style path relative to the /v1/admin mount, e.g. "/bookings/:bookingId/status". */
  path: string;
  /** Required permission, or "authenticated" for identity introspection available to every role. */
  permission: AdminPermission | "authenticated";
}

export const ADMIN_ROUTE_RULES: readonly AdminRouteRule[] = Object.freeze([
  // Identity & system
  { method: "GET", path: "/me/permissions", permission: "authenticated" },
  { method: "GET", path: "/rbac/permissions", permission: "authenticated" },
  { method: "GET", path: "/overview", permission: "overview:read" },
  { method: "GET", path: "/system/status", permission: "overview:read" },
  { method: "GET", path: "/analytics/metrics", permission: "overview:read" },
  { method: "GET", path: "/analytics/summary", permission: "overview:read" },
  { method: "GET", path: "/dispatch/metrics", permission: "overview:read" },

  // Global search: each result group is further filtered by the caller's read permissions.
  { method: "GET", path: "/search", permission: "overview:read" },

  // Platform settings (TSK-PAYMENT-WORKER-UX-001 P4)
  { method: "GET", path: "/settings", permission: "settings:read" },
  { method: "PUT", path: "/settings", permission: "settings:write" },
  { method: "GET", path: "/settings/history", permission: "settings:read" },

  // Catalogue & pricing
  { method: "GET", path: "/services", permission: "catalogue:read" },
  { method: "POST", path: "/services", permission: "catalogue:write" },
  { method: "GET", path: "/services/:slug/impact", permission: "catalogue:read" },
  { method: "POST", path: "/services/:slug/duplicate", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/status", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/visibility", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/retire", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/restore", permission: "catalogue:write" },
  { method: "PUT", path: "/services/:slug", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/options", permission: "catalogue:write" },
  { method: "PUT", path: "/services/:slug/options/:optionId", permission: "catalogue:write" },
  { method: "DELETE", path: "/services/:slug/options/:optionId", permission: "catalogue:write" },
  { method: "POST", path: "/services/:slug/addons", permission: "catalogue:write" },
  { method: "PUT", path: "/services/:slug/addons/:addonId", permission: "catalogue:write" },
  { method: "DELETE", path: "/services/:slug/addons/:addonId", permission: "catalogue:write" },
  { method: "PUT", path: "/services/:slug/pricing", permission: "catalogue:write" },
  { method: "GET", path: "/categories", permission: "catalogue:read" },
  { method: "GET", path: "/bundles", permission: "catalogue:read" },
  { method: "PUT", path: "/bundles/:bundleId", permission: "catalogue:write" },

  // Service areas
  { method: "GET", path: "/service-areas", permission: "service_areas:read" },
  { method: "GET", path: "/service-areas/states", permission: "service_areas:read" },
  { method: "PATCH", path: "/service-areas/state/:stateName", permission: "service_areas:write" },
  { method: "PATCH", path: "/service-areas/region/:regionName", permission: "service_areas:write" },
  { method: "POST", path: "/service-areas", permission: "service_areas:write" },
  { method: "PUT", path: "/service-areas/:cityId", permission: "service_areas:write" },
  { method: "DELETE", path: "/service-areas/:cityId", permission: "service_areas:write" },

  // Audit
  { method: "GET", path: "/audit-logs", permission: "audit:read" },

  // Promotions, banners, device eligibility
  { method: "GET", path: "/coupons", permission: "promotions:read" },
  { method: "POST", path: "/coupons", permission: "promotions:write" },
  { method: "PUT", path: "/coupons/:id/toggle-active", permission: "promotions:write" },
  { method: "GET", path: "/coupons/:id/redemptions", permission: "promotions:read" },
  { method: "GET", path: "/banners", permission: "promotions:read" },
  { method: "POST", path: "/banners", permission: "promotions:write" },
  { method: "GET", path: "/promotional-eligibility", permission: "promotions:read" },
  { method: "POST", path: "/promotional-eligibility/reassign", permission: "promotions:write" },

  // Plans & subscriptions
  { method: "GET", path: "/plans", permission: "subscriptions:read" },
  { method: "POST", path: "/plans", permission: "subscriptions:write" },
  { method: "GET", path: "/subscriptions", permission: "subscriptions:read" },
  { method: "POST", path: "/subscriptions/:id/cancel", permission: "subscriptions:write" },
  { method: "POST", path: "/subscriptions/:id/pause", permission: "subscriptions:write" },
  { method: "POST", path: "/subscriptions/:id/resume", permission: "subscriptions:write" },

  // Bookings & dispatch
  { method: "GET", path: "/bookings", permission: "dispatch:read" },
  { method: "GET", path: "/bookings/:bookingId", permission: "dispatch:read" },
  { method: "POST", path: "/bookings/:bookingId/assign", permission: "dispatch:write" },
  { method: "POST", path: "/bookings/:bookingId/auto-assign", permission: "dispatch:write" },
  { method: "POST", path: "/bookings/:bookingId/unassign", permission: "dispatch:write" },
  { method: "POST", path: "/bookings/:bookingId/status", permission: "dispatch:write" },
  { method: "GET", path: "/dispatch/overview", permission: "dispatch:read" },

  // Lifecycle recovery & durable outbox (TSK-LIFECYCLE-RECOVERY-001)
  { method: "GET", path: "/recovery/tasks", permission: "dispatch:read" },
  { method: "GET", path: "/recovery/summary", permission: "dispatch:read" },
  { method: "POST", path: "/recovery/reconcile-now", permission: "dispatch:write" },
  { method: "POST", path: "/recovery/tasks/:taskId/retry", permission: "dispatch:write" },

  // Customers
  { method: "GET", path: "/customers", permission: "support:read" },

  // Partners & KYC
  { method: "GET", path: "/partners", permission: "partners:read" },
  { method: "POST", path: "/partners", permission: "partners:write" },
  { method: "PUT", path: "/partners/:uid/verify", permission: "partners:write" },
  { method: "GET", path: "/partners/:uid/kyc", permission: "partners:read" },
  { method: "POST", path: "/partners/:uid/kyc/verify-document", permission: "partners:write" },
  { method: "POST", path: "/partners/:uid/kyc/verify-bank", permission: "partners:write" },
  { method: "POST", path: "/partners/:uid/kyc/background-check", permission: "partners:write" },
  { method: "POST", path: "/partners/:uid/verification-status", permission: "partners:write" },
  { method: "PUT", path: "/partners/:uid/verification-status", permission: "partners:write" },
  { method: "POST", path: "/partners/:uid/evict", permission: "partners:write" },


  // Support & reviews
  { method: "GET", path: "/support/tickets", permission: "support:read" },
  { method: "POST", path: "/support/tickets/:ticketId/status", permission: "support:write" },
  { method: "GET", path: "/reviews", permission: "support:read" },

  // Demand pools
  { method: "GET", path: "/demand-pools", permission: "demand_pools:read" },
  { method: "POST", path: "/demand-pools", permission: "demand_pools:write" },
  { method: "PATCH", path: "/demand-pools/:poolId", permission: "demand_pools:write" },
  { method: "GET", path: "/demand-pools/:poolId/commitments", permission: "demand_pools:read" },

  // Device sessions & security (customer-account protection is a support function)
  { method: "GET", path: "/sessions", permission: "support:read" },
  { method: "GET", path: "/users/:uid/sessions", permission: "support:read" },
  { method: "POST", path: "/sessions/:sessionId/revoke", permission: "support:write" },
  { method: "POST", path: "/users/:uid/sessions/revoke-all", permission: "support:write" },

  // Safety & Emergency Incidents (TSK-SAF-002)
  { method: "GET", path: "/safety/incidents", permission: "support:read" },
  { method: "GET", path: "/safety/incidents/:incidentId", permission: "support:read" },
  { method: "POST", path: "/safety/incidents/:incidentId/acknowledge", permission: "support:write" },
  { method: "POST", path: "/safety/incidents/:incidentId/assign", permission: "support:write" },
  { method: "POST", path: "/safety/incidents/:incidentId/resolve", permission: "support:write" },
  { method: "POST", path: "/safety/incidents/:incidentId/evict-partner", permission: "support:write" },


  // Finance & Statutory Invoicing / Credit Notes
  { method: "GET", path: "/payments", permission: "finance:read" },
  { method: "GET", path: "/finance/summary", permission: "finance:read" },
  { method: "POST", path: "/payments/:bookingId/refund", permission: "finance:refund" },
  { method: "GET", path: "/payouts", permission: "finance:read" },
  { method: "POST", path: "/payouts/generate", permission: "finance:payout" },
  { method: "POST", path: "/payouts/:payoutId/settle", permission: "finance:payout" },
  { method: "GET", path: "/invoices", permission: "finance:read" },
  { method: "GET", path: "/invoices/:invoiceNumber", permission: "finance:read" },
  { method: "GET", path: "/bookings/:bookingId/invoice", permission: "finance:read" },
  { method: "GET", path: "/credit-notes", permission: "finance:read" },
  { method: "GET", path: "/credit-notes/:creditNoteNumber", permission: "finance:read" },
  { method: "GET", path: "/bookings/:bookingId/credit-notes", permission: "finance:read" },
] as AdminRouteRule[]);

interface CompiledRule extends AdminRouteRule {
  regex: RegExp;
  specificity: number;
}

function compile(rule: AdminRouteRule): CompiledRule {
  const segments = rule.path.split("/").filter(Boolean);
  const pattern = segments.map((s) => (s.startsWith(":") ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
  // Static segments outrank parameters so "/service-areas/states" beats "/service-areas/:cityId".
  const specificity = segments.reduce((n, s) => n * 2 + (s.startsWith(":") ? 0 : 1), 1);
  return { ...rule, regex: new RegExp(`^/${pattern}/?$`), specificity };
}

const COMPILED = ADMIN_ROUTE_RULES.map(compile);

export function resolveAdminRoute(method: string, path: string): AdminRouteRule | null {
  const m = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  let best: CompiledRule | null = null;
  for (const rule of COMPILED) {
    if (rule.method === m && rule.regex.test(path) && (!best || rule.specificity > best.specificity)) best = rule;
  }
  return best;
}

export function enforceAdminRoutePolicy(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS") {
    next();
    return;
  }
  const role = (req as AdminRequest).adminUser?.role;
  const rule = resolveAdminRoute(req.method, req.path);
  if (!rule) {
    if (hasAdminPermission(role, "admin:all")) {
      next();
      return;
    }
    res.status(403).json({
      error: "Forbidden. This admin route has no authorization rule for your role.",
      code: "ADMIN_ROUTE_NOT_AUTHORIZED",
      currentRole: role ?? null,
    });
    return;
  }
  if (rule.permission === "authenticated" || hasAdminPermission(role, rule.permission)) {
    next();
    return;
  }
  res.status(403).json({
    error: `Forbidden. Insufficient admin permissions for ${rule.permission}.`,
    code: "INSUFFICIENT_ADMIN_PERMISSIONS",
    requiredPermission: rule.permission,
    currentRole: role ?? null,
  });
}
