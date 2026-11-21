/**
 * Worker job lifecycle after acceptance: trip, arrival, OTPs, extensions and
 * completion, against the status and error codes routes/partner.ts returns.
 */
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { AppState, Text, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: jest.fn() }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});
jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58", BRAND_DARK: "#0A4643", BRAND_LIGHT: "#E6F4F1", CARD: "#FFFFFF",
  INK: "#0F172A", LINE: "#E2E8F0", MUTED: "#64748B", SURFACE: "#F8FAFC",
  triggerHaptic: () => {},
}));

const mockGetJobDetails = jest.fn();
const mockUpdateStatus = jest.fn();
const mockVerifyOtp = jest.fn();
const mockApiPost = jest.fn();
const mockLegacyRequestExtension = jest.fn();
jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    code?: string;
    remainingAttempts?: number;
    constructor(message: string, status: number, code?: string, extras?: { remainingAttempts?: number }) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      if (code !== undefined) this.code = code;
      if (typeof extras?.remainingAttempts === "number") this.remainingAttempts = extras.remainingAttempts;
    }
  }
  return {
    ApiError,
    api: { post: (...a: unknown[]) => mockApiPost(...a) },
    partnerApi: {
      getJobDetails: (...a: unknown[]) => mockGetJobDetails(...a),
      updateStatus: (...a: unknown[]) => mockUpdateStatus(...a),
      verifyOtpHandshake: (...a: unknown[]) => mockVerifyOtp(...a),
      requestExtension: (...a: unknown[]) => mockLegacyRequestExtension(...a),
    },
  };
});

const mockStore: any = {
  partnerToken: "partner-session",
  activeJob: null,
  updateActiveJobStatus: jest.fn((status: string) => {
    mockStore.activeJob = { ...mockStore.activeJob, status };
  }),
  setActiveJob: jest.fn(),
  clearPartnerSession: jest.fn(),
};
jest.mock("@/store", () => ({ usePartnerStore: () => mockStore }));

import { ApiError } from "@/lib/api";
import PartnerActiveJobScreen from "../../app/partner/active-job";
import {
  classifyJobError,
  hasPendingExtension,
  requestPartnerExtension,
  summarizeExtensions,
  PartnerSessionMissingError,
} from "../lib/partner-lifecycle";

const BOOKING = "ZA-LIFE-1";
const apiError = (message: string, status: number, code?: string, extras?: { remainingAttempts?: number }) =>
  new (ApiError as any)(message, status, code, extras);

const job = (status: string) => ({
  assignmentId: "ASG-1",
  bookingId: BOOKING,
  status,
  scheduledDate: "2026-11-19",
  scheduledWindow: "12:00 - 15:00",
  locality: "Sector 62",
  city: "Noida",
});

/** A masked (pre-arrival) or revealed (arrived) worker job payload, as maskBookingForWorker builds it. */
function details(bookingStatus: string, assignmentStatus: string, extra: Record<string, unknown> = {}) {
  const revealed = ["PARTNER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(bookingStatus);
  return {
    data: {
      booking: {
        bookingId: BOOKING,
        status: bookingStatus,
        items: [{ serviceName: "Kitchen Deep Clean" }],
        address: {
          locality: "Sector 62",
          city: "Noida",
          societyOrBuilding: "Lotus Towers",
          ...(revealed ? { flatOrHouse: "B-1204", contactPhone: "+919800000001", gateInstructions: "Gate 3" } : {}),
        },
        serverNow: "2026-11-19T10:00:00.000Z",
        ...extra,
      },
      assignment: { status: assignmentStatus },
      serverNow: "2026-11-19T10:00:00.000Z",
    },
  };
}

function texts(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string" || typeof x === "number").join("") : String(c ?? "");
    })
    .join(" | ");
}

function button(tree: renderer.ReactTestRenderer, label: string) {
  const match = tree.root.findAll(
    (n: any) => n.type === TouchableOpacity && n.findAll((c: any) => c.type === Text && texts({ root: c } as any).includes(label)).length > 0,
  );
  if (match.length === 0) throw new Error(`No button "${label}" in: ${texts(tree)}`);
  return match[0]!;
}
const hasButton = (tree: renderer.ReactTestRenderer, label: string) => {
  try {
    button(tree, label);
    return true;
  } catch {
    return false;
  }
};
const byTestId = (tree: renderer.ReactTestRenderer, id: string) => tree.root.findAll((n: any) => n.props?.testID === id);

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

let currentTree: renderer.ReactTestRenderer | null = null;

async function render() {
  if (currentTree) {
    act(() => {
      try {
        currentTree?.unmount();
      } catch {}
    });
    currentTree = null;
  }
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<PartnerActiveJobScreen />);
  });
  await flush();
  currentTree = tree;
  return tree;
}

async function press(tree: renderer.ReactTestRenderer, label: string) {
  await act(async () => {
    button(tree, label).props.onPress();
  });
  await flush();
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Worker job lifecycle (trip → OTP → extension → completion)", () => {
  let appStateSpy: jest.SpyInstance;

  beforeEach(() => {
    [mockGetJobDetails, mockUpdateStatus, mockVerifyOtp, mockApiPost, mockLegacyRequestExtension].forEach((m) => m.mockReset());
    mockReplace.mockClear();
    mockStore.updateActiveJobStatus.mockClear();
    mockStore.clearPartnerSession.mockClear();
    mockStore.setActiveJob.mockClear();
    mockStore.partnerToken = "partner-session";
    appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((() => ({ remove: jest.fn() })) as any);
  });
  afterEach(() => {
    appStateSpy.mockRestore();
    if (currentTree) {
      act(() => {
        try {
          currentTree?.unmount();
        } catch {}
      });
      currentTree = null;
    }
  });

  it("success: start trip and arrival use the partner token and apply the status the server returns", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    expect(mockGetJobDetails).toHaveBeenCalledWith(BOOKING, "partner-session");

    mockUpdateStatus.mockResolvedValueOnce({ data: { bookingId: BOOKING, status: "PARTNER_EN_ROUTE" } });
    await press(tree, "Start Trip");
    expect(mockUpdateStatus).toHaveBeenCalledWith(BOOKING, "EN_ROUTE", expect.any(String), "partner-session");
    expect(mockStore.activeJob.status).toBe("EN_ROUTE");

    mockUpdateStatus.mockResolvedValueOnce({ data: { bookingId: BOOKING, status: "PARTNER_ARRIVED" } });
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ARRIVED", "ARRIVED"));
    await act(async () => {
      tree.update(<PartnerActiveJobScreen />);
    });
    await press(tree, "I Have Arrived");
    expect(mockStore.activeJob.status).toBe("ARRIVED");
    // Arrival re-reads the job so the server-released doorstep details appear.
    expect(mockGetJobDetails).toHaveBeenCalledTimes(2);
    await act(async () => {
      tree.update(<PartnerActiveJobScreen />);
    });
    expect(texts(tree)).toContain("B-1204");
  });

  it("privacy: before arrival the flat number, phone and gate notes are not shown", async () => {
    mockStore.activeJob = job("EN_ROUTE");
    // Even if a response carried them early, the screen withholds them until arrival.
    mockGetJobDetails.mockResolvedValue(
      details("PARTNER_EN_ROUTE", "EN_ROUTE", {
        address: { locality: "Sector 62", city: "Noida", flatOrHouse: "B-1204", contactPhone: "+919800000001", gateInstructions: "Gate 3" },
      }),
    );
    const tree = await render();
    const all = texts(tree);
    expect(all).not.toContain("B-1204");
    expect(all).not.toContain("Gate 3");
    expect(hasButton(tree, "Call Customer")).toBe(false);
    expect(all).toContain("unmasked upon arrival");
  });

  it("cancelled booking: a 403 on load ends the job instead of reporting a connection problem", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockRejectedValue(apiError("Forbidden: You are not assigned to this job.", 403));
    const tree = await render();
    expect(byTestId(tree, "job-ended-banner").length).toBeGreaterThan(0);
    expect(byTestId(tree, "job-details-error")).toHaveLength(0);
    expect(hasButton(tree, "Start Trip")).toBe(false);
    expect(hasButton(tree, "Open Turn-by-Turn GPS Maps")).toBe(false);
  });

  it("a job the server no longer assigns is never shown as successfully completed", async () => {
    // Found in the browser check: the ended banner rendered alongside the success card.
    mockStore.activeJob = job("COMPLETED");
    mockGetJobDetails.mockRejectedValue(apiError("Forbidden: You are not assigned to this job.", 403));
    const tree = await render();
    expect(byTestId(tree, "job-ended-banner").length).toBeGreaterThan(0);
    expect(texts(tree)).not.toContain("Job Completed Successfully!");
    expect(texts(tree)).not.toContain("Doorstep details visible");
  });

  it("cancelled mid-trip: a 404 on arrival withdraws every action", async () => {
    mockStore.activeJob = job("EN_ROUTE");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_EN_ROUTE", "EN_ROUTE"));
    const tree = await render();
    mockUpdateStatus.mockRejectedValueOnce(apiError("Active assignment not found.", 404));
    await press(tree, "I Have Arrived");
    expect(byTestId(tree, "job-ended-banner").length).toBeGreaterThan(0);
    expect(hasButton(tree, "I Have Arrived")).toBe(false);
    expect(mockStore.activeJob.status).toBe("EN_ROUTE"); // never advanced locally
  });

  it("status mismatch: a 409 shows the server's reason and re-reads the job's real status", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValueOnce(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    mockUpdateStatus.mockRejectedValueOnce(
      apiError("This job can no longer be marked EN_ROUTE (booking is PARTNER_ARRIVED).", 409, "BOOKING_NOT_ACTIVE"),
    );
    mockGetJobDetails.mockResolvedValueOnce(details("PARTNER_ARRIVED", "ARRIVED"));
    await press(tree, "Start Trip");
    expect(texts(tree)).toContain("booking is PARTNER_ARRIVED");
    expect(mockGetJobDetails).toHaveBeenCalledTimes(2);
    expect(mockStore.updateActiveJobStatus).toHaveBeenLastCalledWith("ARRIVED");
  });

  it("status mismatch on start OTP: 'already in progress' re-syncs to the in-progress step", async () => {
    mockStore.activeJob = job("ARRIVED");
    mockGetJobDetails.mockResolvedValueOnce(details("PARTNER_ARRIVED", "ARRIVED"));
    const tree = await render();
    const input = tree.root.findAll((n: any) => n.props?.placeholder === "4-digit OTP")[0]!;
    await act(async () => input.props.onChangeText("4821"));
    mockVerifyOtp.mockRejectedValueOnce(apiError("Service is already in progress.", 400));
    mockGetJobDetails.mockResolvedValueOnce(
      details("IN_PROGRESS", "IN_PROGRESS", { startedAt: "2026-11-19T09:50:00.000Z" }),
    );
    await press(tree, "Verify & Start Service");
    expect(mockVerifyOtp).toHaveBeenCalledWith(BOOKING, "4821", "START", "partner-session");
    expect(mockStore.updateActiveJobStatus).toHaveBeenLastCalledWith("IN_PROGRESS");
  });

  it("wrong OTP keeps the server's remaining-attempts count and does not re-sync", async () => {
    mockStore.activeJob = job("ARRIVED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ARRIVED", "ARRIVED"));
    const tree = await render();
    const input = tree.root.findAll((n: any) => n.props?.placeholder === "4-digit OTP")[0]!;
    await act(async () => input.props.onChangeText("1111"));
    mockVerifyOtp.mockRejectedValueOnce(
      apiError("Invalid check-in verification code. Please confirm with customer.", 400, undefined, { remainingAttempts: 3 }),
    );
    await press(tree, "Verify & Start Service");
    expect(texts(tree)).toContain("3 attempts left");
    expect(mockGetJobDetails).toHaveBeenCalledTimes(1);
  });

  it("session expiry mid-job: a 401 clears the partner session and goes to partner login", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    mockUpdateStatus.mockRejectedValueOnce(apiError("Session has been revoked or expired.", 401, "SESSION_REVOKED"));
    await press(tree, "Start Trip");
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/partner/login");
  });

  it("session expiry on load also clears the session (login would otherwise bounce back)", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockRejectedValue(apiError("Unauthorized.", 401));
    await render();
    expect(mockStore.clearPartnerSession).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/partner/login");
  });

  it("network failure: says the step may not be recorded, re-checks the job, and the retry succeeds", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    mockUpdateStatus.mockRejectedValueOnce(new TypeError("Network request failed"));
    await press(tree, "Start Trip");
    expect(texts(tree)).toContain("may not have been recorded");
    expect(mockGetJobDetails).toHaveBeenCalledTimes(2);
    expect(mockStore.activeJob.status).toBe("ACCEPTED");

    mockUpdateStatus.mockResolvedValueOnce({ data: { bookingId: BOOKING, status: "PARTNER_EN_ROUTE" } });
    await press(tree, "Start Trip");
    expect(mockStore.activeJob.status).toBe("EN_ROUTE");
  });

  it("duplicate taps: a second tap while the first step is in flight sends nothing", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    const pending = deferred<any>();
    mockUpdateStatus.mockReturnValueOnce(pending.promise);
    const btn = button(tree, "Start Trip");
    await act(async () => {
      btn.props.onPress();
      btn.props.onPress();
    });
    expect(mockUpdateStatus).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ data: { status: "PARTNER_EN_ROUTE" } }));
    await flush();
  });

  it("no partner session: no step is sent with any other credential", async () => {
    mockStore.activeJob = job("ACCEPTED");
    mockGetJobDetails.mockResolvedValue(details("PARTNER_ASSIGNED", "ACCEPTED"));
    const tree = await render();
    mockStore.partnerToken = null;
    await act(async () => {
      tree.update(<PartnerActiveJobScreen />);
    });
    await act(async () => {
      button(tree, "Start Trip").props.onPress();
    });
    expect(mockUpdateStatus).not.toHaveBeenCalled();
    expect(mockStore.clearPartnerSession).toHaveBeenCalled();
  });

  describe("extensions", () => {
    async function inProgress(extensions: unknown[] = []) {
      mockStore.activeJob = job("IN_PROGRESS");
      mockGetJobDetails.mockResolvedValue(
        details("IN_PROGRESS", "IN_PROGRESS", { startedAt: "2026-11-19T09:30:00.000Z", extensions }),
      );
      return render();
    }

    it("opens a real panel and sends the field the server validates (durationMinutes)", async () => {
      const tree = await inProgress();
      await press(tree, "Request More Time");
      expect(byTestId(tree, "extension-panel").length).toBeGreaterThan(0);
      await act(async () => byTestId(tree, "extension-duration-45")[0]!.props.onPress());

      mockApiPost.mockResolvedValueOnce({
        success: true,
        data: { message: "Extension request submitted for customer confirmation.", extension: { status: "PENDING", durationMinutes: 45 } },
      });
      mockGetJobDetails.mockResolvedValue(
        details("IN_PROGRESS", "IN_PROGRESS", {
          startedAt: "2026-11-19T09:30:00.000Z",
          extensions: [{ extensionId: "EXT-1", durationMinutes: 45, status: "PENDING", newWindowEnd: "15:45" }],
        }),
      );
      await press(tree, "Send request");

      expect(mockApiPost).toHaveBeenCalledWith(
        `/partner/jobs/${BOOKING}/request-extension`,
        expect.objectContaining({ durationMinutes: 45 }),
        "partner-session",
      );
      expect(mockApiPost.mock.calls[0][1]).not.toHaveProperty("extensionMinutes");
      expect(mockLegacyRequestExtension).not.toHaveBeenCalled();
      expect(texts(tree)).toContain("submitted for customer confirmation");
      // Shown as the server recorded it, and a second request is blocked meanwhile.
      expect(texts(tree)).toContain("Waiting for customer confirmation");
      expect(button(tree, "Extra time awaiting customer").props.disabled).toBe(true);
    });

    it("409 PARTNER_UNAVAILABLE shows the server's reason in the panel", async () => {
      const tree = await inProgress();
      await press(tree, "Request More Time");
      mockApiPost.mockRejectedValueOnce(
        apiError("You have a conflicting scheduled appointment and cannot extend this job.", 409, "PARTNER_UNAVAILABLE"),
      );
      await press(tree, "Send request");
      expect(byTestId(tree, "extension-error").length).toBeGreaterThan(0);
      expect(texts(tree)).toContain("conflicting scheduled appointment");
      expect(byTestId(tree, "extension-panel").length).toBeGreaterThan(0);
    });

    it("duplicate taps on Send request send one extension", async () => {
      const tree = await inProgress();
      await press(tree, "Request More Time");
      const pending = deferred<any>();
      mockApiPost.mockReturnValueOnce(pending.promise);
      const btn = byTestId(tree, "extension-submit")[0]!;
      await act(async () => {
        btn.props.onPress();
        btn.props.onPress();
      });
      expect(mockApiPost).toHaveBeenCalledTimes(1);
      await act(async () => pending.resolve({ data: {} }));
      await flush();
    });

    it("an approved extension shows the new end time from the server", async () => {
      const tree = await inProgress([
        { extensionId: "EXT-2", durationMinutes: 30, status: "APPROVED", newWindowEnd: "15:30" },
      ]);
      expect(texts(tree)).toContain("Visit now ends at 15:30");
      expect(hasButton(tree, "Request More Time")).toBe(true);
    });
  });

  it("completion: shows the server's completed state without promising a credited payout", async () => {
    mockStore.activeJob = job("IN_PROGRESS");
    mockGetJobDetails.mockResolvedValue(details("IN_PROGRESS", "IN_PROGRESS", { startedAt: "2026-11-19T09:30:00.000Z" }));
    const tree = await render();
    const inputs = tree.root.findAll((n: any) => n.props?.placeholder === "4-digit OTP");
    await act(async () => inputs[inputs.length - 1]!.props.onChangeText("7310"));
    mockVerifyOtp.mockResolvedValueOnce({ success: true, newStatus: "COMPLETED", completedAt: "2026-11-19T10:05:00.000Z" });
    await press(tree, "Verify & Complete Job");
    expect(mockVerifyOtp).toHaveBeenCalledWith(BOOKING, "7310", "END", "partner-session");
    expect(mockStore.activeJob.status).toBe("COMPLETED");
    const all = texts(tree);
    expect(all).toContain("Job Completed Successfully!");
    expect(all.toLowerCase()).not.toContain("credited");
    expect(all.toLowerCase()).not.toContain("settled weekly");
    expect(hasButton(tree, "View Earnings")).toBe(true);
  });
});

describe("partner-lifecycle helpers", () => {
  it("maps the server's step errors", () => {
    expect(classifyJobError(apiError("x", 401), "ARRIVED").kind).toBe("SESSION_EXPIRED");
    expect(classifyJobError(apiError("x", 403), "LOAD").kind).toBe("JOB_ENDED");
    expect(classifyJobError(apiError("x", 404), "EN_ROUTE").kind).toBe("JOB_ENDED");
    expect(classifyJobError(apiError("x", 409, "BOOKING_NOT_ACTIVE"), "EN_ROUTE")).toMatchObject({ kind: "STATE_CONFLICT", resync: true });
    expect(classifyJobError(apiError("x", 403), "END_OTP").kind).toBe("JOB_ENDED");
    expect(classifyJobError(apiError("locked", 429), "START_OTP")).toMatchObject({ kind: "REJECTED", remainingAttempts: 0, resync: false });
    expect(classifyJobError(apiError("ops", 409, "OTP_NOT_ISSUED"), "START_OTP")).toMatchObject({ kind: "REJECTED", resync: false });
    expect(classifyJobError(apiError("x", 409, "BOOKING_STATE_CONFLICT"), "END_OTP").kind).toBe("STATE_CONFLICT");
    expect(classifyJobError(apiError("x", 400, "PARTNER_NOT_ARRIVED"), "START_OTP").kind).toBe("STATE_CONFLICT");
    expect(classifyJobError(apiError("x", 403), "EXTENSION").kind).toBe("STATE_CONFLICT");
    expect(classifyJobError(apiError("Network request timed out.", 408, "TIMEOUT"), "ARRIVED").kind).toBe("NETWORK");
    expect(classifyJobError(new TypeError("Failed to fetch"), "LOAD").kind).toBe("NETWORK");
    expect(classifyJobError(apiError("boom", 500), "ARRIVED")).toMatchObject({ kind: "NETWORK", resync: true });
  });

  it("refuses to request an extension without a partner token (no customer-token fallback)", async () => {
    mockApiPost.mockReset();
    await expect(requestPartnerExtension(BOOKING, 30, null)).rejects.toBeInstanceOf(PartnerSessionMissingError);
    await expect(requestPartnerExtension(BOOKING, 30, "  ")).rejects.toBeInstanceOf(PartnerSessionMissingError);
    await expect(requestPartnerExtension(BOOKING, 20 as any, "tok")).rejects.toThrow("15, 30, 45 or 60");
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it("summarises only extensions the server recorded with a known status", () => {
    const rows = summarizeExtensions([
      { extensionId: "A", durationMinutes: 15, status: "PENDING", newWindowEnd: "15:15" },
      { extensionId: "B", durationMinutes: 30, status: "REJECTED" },
      { extensionId: "C", durationMinutes: 30, status: "MYSTERY" },
      { extensionId: "D", status: "APPROVED" },
    ]);
    expect(rows.map((r) => [r.id, r.statusLabel])).toEqual([
      ["A", "Waiting for customer confirmation"],
      ["B", "Declined by customer"],
    ]);
    expect(hasPendingExtension(undefined)).toBe(false);
    expect(hasPendingExtension([{ durationMinutes: 15, status: "PENDING" }])).toBe(true);
  });
});
