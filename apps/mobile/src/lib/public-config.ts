/**
 * Operator settings the customer app reads (admin console → Settings; GET /v1/config/public).
 * Every field has a safe fallback, so a failed fetch never blocks the app. The server still
 * enforces what matters (e.g. instant bookings are refused when paused).
 */
import { useQuery } from "@tanstack/react-query";
import { configApi } from "@/lib/api";

export interface PublicConfig {
  announcement: { enabled: boolean; message: string; tone: "info" | "warning" };
  instantBookingEnabled: boolean;
  support: { phone: string | null; hours: string | null };
}

export const DEFAULT_PUBLIC_CONFIG: PublicConfig = {
  announcement: { enabled: false, message: "", tone: "info" },
  instantBookingEnabled: true,
  support: { phone: null, hours: null },
};

export function parsePublicConfig(raw: Record<string, unknown> | null | undefined): PublicConfig {
  const r = raw || {};
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const message = str(r["ops.announcement.message"]).slice(0, 140);
  return {
    announcement: {
      enabled: r["ops.announcement.enabled"] === true && message.length > 0,
      message,
      tone: r["ops.announcement.tone"] === "warning" ? "warning" : "info",
    },
    instantBookingEnabled: r["bookings.instantBookingEnabled"] !== false,
    support: { phone: str(r["support.phone"]) || null, hours: str(r["support.hours"]) || null },
  };
}

export function usePublicConfig(): PublicConfig {
  const { data } = useQuery({
    queryKey: ["public-config"],
    queryFn: () => configApi.getPublic(),
    staleTime: 30_000,
    retry: 1,
  });
  return parsePublicConfig(data?.data);
}
