import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TextInput, TouchableOpacity, ActivityIndicator } from "react-native";

jest.mock("react-native/src/private/animated/NativeAnimatedHelper");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => {},
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  triggerHaptic: jest.fn(),
}));

const mockApi = {
  requestOtp: jest.fn(),
  verifyOtp: jest.fn(),
  getDemoConfig: jest.fn(),
  demoLogin: jest.fn(),
};

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status: number, code?: string) {
      super(message);
      this.status = status;
      if (code !== undefined) {
        this.code = code;
      }
    }
  }
  return {
    ApiError,
    partnerApi: {
      requestOtp: (...a: unknown[]) => mockApi.requestOtp(...a),
      verifyOtp: (...a: unknown[]) => mockApi.verifyOtp(...a),
      getDemoConfig: (...a: unknown[]) => mockApi.getDemoConfig(...a),
      demoLogin: (...a: unknown[]) => mockApi.demoLogin(...a),
    },
  };
});

const mockSetPartnerSession = jest.fn();
jest.mock("@/store", () => ({
  usePartnerStore: () => ({
    setPartnerSession: mockSetPartnerSession,
  }),
}));

import { ApiError } from "@/lib/api";
import PartnerLoginScreen from "../../app/partner/login";

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
    })
    .join(" | ");
}

describe("Worker App Demo Login & OTP Testing UX", () => {
  const originalEnv = process.env.NODE_ENV;
  let currentTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    mockApi.getDemoConfig.mockResolvedValue({
      enabled: true,
      phone: "9000000001",
      formattedPhone: "+91 90000 00001",
      name: "Meera (Demo)",
      primaryService: "Household Specialist",
      otp: "123456",
      isSeeded: true,
    });
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
    if (currentTree) {
      act(() => {
        try {
          currentTree?.unmount();
        } catch {}
      });
      currentTree = null;
    }
  });

  it("renders demo worker credentials and 'Login as Demo Worker' button in dev mode", async () => {
    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const text = allText(currentTree!);
    expect(text).toContain("LOCAL DEV TESTING");
    expect(text).toContain("Meera (Demo)");
    expect(text).toContain("+91 90000 00001");
    expect(text).toContain("123456");
    expect(text).toContain("Login as Demo Worker");
    expect(text).toContain("Autofill Demo Phone (9000000001)");
  });

  it("one-click 'Login as Demo Worker' executes demo login, stores session and navigates to dashboard", async () => {
    mockApi.demoLogin.mockResolvedValueOnce({
      success: true,
      data: {
        token: "jwt-demo-worker-token",
        partner: {
          uid: "partner-demo-worker",
          fullName: "Meera (Demo)",
          phone: "+919000000001",
          primaryService: "Household Specialist",
          verificationStatus: "APPROVED",
          isOnline: true,
          rating: null,
          isDemoAccount: true,
        },
      },
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const demoLoginBtn = currentTree!.root.findByProps({ testID: "demo-worker-login-btn" });
    expect(demoLoginBtn).toBeDefined();

    await act(async () => {
      await demoLoginBtn.props.onPress();
    });

    expect(mockApi.demoLogin).toHaveBeenCalledTimes(1);
    expect(mockSetPartnerSession).toHaveBeenCalledWith(
      "jwt-demo-worker-token",
      expect.objectContaining({
        uid: "partner-demo-worker",
        fullName: "Meera (Demo)",
        phone: "+919000000001",
        isDemoAccount: true,
      })
    );
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/dashboard");
  });

  it("autofills demo phone number on clicking autofill button", async () => {
    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    const phoneInput = currentTree!.root.findByProps({ testID: "partner-phone-input" });
    expect(phoneInput.props.value).toBe("9000000001");
  });

  it("displays clear actionable error when demo worker account is unseeded", async () => {
    mockApi.demoLogin.mockRejectedValueOnce(
      new (ApiError as any)(
        "Demo worker account not found in database. Please run: npm run seed:demo-worker --workspace=apps/backend",
        404,
        "DEMO_WORKER_NOT_SEEDED"
      )
    );

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const demoLoginBtn = currentTree!.root.findByProps({ testID: "demo-worker-login-btn" });
    await act(async () => {
      await demoLoginBtn.props.onPress();
    });

    const text = allText(currentTree!);
    expect(text).toContain("Demo worker account not found in database");
    expect(text).toContain("npm run seed:demo-worker");
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("supports normal OTP step-by-step flow with Autofill & Verify helper for demo worker", async () => {
    mockApi.requestOtp.mockResolvedValueOnce({
      success: true,
      cooldownSec: 30,
      demoAccount: true,
    });
    mockApi.verifyOtp.mockResolvedValueOnce({
      success: true,
      data: {
        token: "jwt-otp-verified-token",
        partner: {
          uid: "partner-demo-worker",
          fullName: "Meera (Demo)",
          phone: "+919000000001",
          primaryService: "Household Specialist",
          verificationStatus: "APPROVED",
          isOnline: true,
          rating: null,
          isDemoAccount: true,
        },
      },
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    // 1. Autofill demo phone
    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    // 2. Request OTP
    const sendOtpBtn = currentTree!.root.findByProps({ testID: "send-otp-btn" });
    await act(async () => {
      await sendOtpBtn.props.onPress();
    });

    expect(mockApi.requestOtp).toHaveBeenCalledWith("9000000001");

    // 3. Verify on OTP step
    const otpBanner = currentTree!.root.findByProps({ testID: "dev-otp-banner" });
    expect(otpBanner).toBeDefined();
    expect(allText({ root: otpBanner } as any)).toContain("DEMO worker account (local dev). Code: 123456");

    // 4. Autofill & verify
    const autofillOtpBtn = currentTree!.root.findByProps({ testID: "autofill-otp-btn" });
    await act(async () => {
      await autofillOtpBtn.props.onPress();
    });

    expect(mockApi.verifyOtp).toHaveBeenCalledWith("9000000001", "123456");
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/dashboard");
  });

  it("can return from OTP step to phone step via Change Phone", async () => {
    mockApi.requestOtp.mockResolvedValueOnce({
      success: true,
      cooldownSec: 30,
      demoAccount: true,
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    const sendOtpBtn = currentTree!.root.findByProps({ testID: "send-otp-btn" });
    await act(async () => {
      await sendOtpBtn.props.onPress();
    });

    // Now on OTP step
    expect(currentTree!.root.findByProps({ testID: "otp-input" })).toBeDefined();

    // Tap Change phone
    const changePhoneBtn = currentTree!.root.findByProps({ testID: "change-phone-btn" });
    await act(async () => {
      changePhoneBtn.props.onPress();
    });

    // Back on PHONE step
    expect(currentTree!.root.findByProps({ testID: "partner-phone-input" })).toBeDefined();
  });

  it("hides demo login button, credentials card, and dev OTP banner in production mode", async () => {
    mockApi.getDemoConfig.mockResolvedValueOnce({ enabled: false });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });

    const text = allText(currentTree!);
    expect(text).not.toContain("LOCAL DEV TESTING");
    expect(text).not.toContain("Login as Demo Worker");
    expect(text).not.toContain("Autofill Demo Phone");
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-card" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-login-btn" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "autofill-demo-phone-btn" })).toHaveLength(0);
  });
});
import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text, TextInput, TouchableOpacity, ActivityIndicator } from "react-native";

jest.mock("react-native/src/private/animated/NativeAnimatedHelper");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => {},
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaView: View };
});

jest.mock("@/ui/tokens", () => ({
  BRAND: "#0D5C58",
  BRAND_DARK: "#0A4643",
  BRAND_LIGHT: "#E6F4F1",
  CARD: "#FFFFFF",
  INK: "#0F172A",
  LINE: "#E2E8F0",
  MUTED: "#64748B",
  SURFACE: "#F8FAFC",
  triggerHaptic: jest.fn(),
}));

const mockApi = {
  requestOtp: jest.fn(),
  verifyOtp: jest.fn(),
  getDemoConfig: jest.fn(),
  demoLogin: jest.fn(),
};

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status: number, code?: string) {
      super(message);
      this.status = status;
      if (code !== undefined) {
        this.code = code;
      }
    }
  }
  return {
    ApiError,
    partnerApi: {
      requestOtp: (...a: unknown[]) => mockApi.requestOtp(...a),
      verifyOtp: (...a: unknown[]) => mockApi.verifyOtp(...a),
      getDemoConfig: (...a: unknown[]) => mockApi.getDemoConfig(...a),
      demoLogin: (...a: unknown[]) => mockApi.demoLogin(...a),
    },
  };
});

const mockSetPartnerSession = jest.fn();
jest.mock("@/store", () => ({
  usePartnerStore: () => ({
    setPartnerSession: mockSetPartnerSession,
  }),
}));

import { ApiError } from "@/lib/api";
import PartnerLoginScreen from "../../app/partner/login";

function allText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((t: any) => {
      const c = t.props.children;
      return Array.isArray(c) ? c.filter((x: unknown) => typeof x === "string").join("") : String(c);
    })
    .join(" | ");
}

describe("Worker App Demo Login & OTP Testing UX", () => {
  const originalEnv = process.env.NODE_ENV;
  let currentTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    mockApi.getDemoConfig.mockResolvedValue({
      enabled: true,
      phone: "9000000001",
      formattedPhone: "+91 90000 00001",
      name: "Meera (Demo)",
      primaryService: "Household Specialist",
      otp: "123456",
      isSeeded: true,
    });
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
    if (currentTree) {
      act(() => {
        try {
          currentTree?.unmount();
        } catch {}
      });
      currentTree = null;
    }
  });

  it("renders demo worker credentials and 'Login as Demo Worker' button in dev mode", async () => {
    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const text = allText(currentTree!);
    expect(text).toContain("LOCAL DEV TESTING");
    expect(text).toContain("Meera (Demo)");
    expect(text).toContain("+91 90000 00001");
    expect(text).toContain("123456");
    expect(text).toContain("Login as Demo Worker");
    expect(text).toContain("Autofill Demo Phone (9000000001)");
  });

  it("one-click 'Login as Demo Worker' executes demo login, stores session and navigates to dashboard", async () => {
    mockApi.demoLogin.mockResolvedValueOnce({
      success: true,
      data: {
        token: "jwt-demo-worker-token",
        partner: {
          uid: "partner-demo-worker",
          fullName: "Meera (Demo)",
          phone: "+919000000001",
          primaryService: "Household Specialist",
          verificationStatus: "APPROVED",
          isOnline: true,
          rating: null,
          isDemoAccount: true,
        },
      },
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const demoLoginBtn = currentTree!.root.findByProps({ testID: "demo-worker-login-btn" });
    expect(demoLoginBtn).toBeDefined();

    await act(async () => {
      await demoLoginBtn.props.onPress();
    });

    expect(mockApi.demoLogin).toHaveBeenCalledTimes(1);
    expect(mockSetPartnerSession).toHaveBeenCalledWith(
      "jwt-demo-worker-token",
      expect.objectContaining({
        uid: "partner-demo-worker",
        fullName: "Meera (Demo)",
        phone: "+919000000001",
        isDemoAccount: true,
      })
    );
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/dashboard");
  });

  it("autofills demo phone number on clicking autofill button", async () => {
    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    const phoneInput = currentTree!.root.findByProps({ testID: "partner-phone-input" });
    expect(phoneInput.props.value).toBe("9000000001");
  });

  it("displays clear actionable error when demo worker account is unseeded", async () => {
    mockApi.demoLogin.mockRejectedValueOnce(
      new (ApiError as any)(
        "Demo worker account not found in database. Please run: npm run seed:demo-worker --workspace=apps/backend",
        404,
        "DEMO_WORKER_NOT_SEEDED"
      )
    );

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const demoLoginBtn = currentTree!.root.findByProps({ testID: "demo-worker-login-btn" });
    await act(async () => {
      await demoLoginBtn.props.onPress();
    });

    const text = allText(currentTree!);
    expect(text).toContain("Demo worker account not found in database");
    expect(text).toContain("npm run seed:demo-worker");
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("supports normal OTP step-by-step flow with Autofill & Verify helper for demo worker", async () => {
    mockApi.requestOtp.mockResolvedValueOnce({
      success: true,
      cooldownSec: 30,
      demoAccount: true,
    });
    mockApi.verifyOtp.mockResolvedValueOnce({
      success: true,
      data: {
        token: "jwt-otp-verified-token",
        partner: {
          uid: "partner-demo-worker",
          fullName: "Meera (Demo)",
          phone: "+919000000001",
          primaryService: "Household Specialist",
          verificationStatus: "APPROVED",
          isOnline: true,
          rating: null,
          isDemoAccount: true,
        },
      },
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    // 1. Autofill demo phone
    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    // 2. Request OTP
    const sendOtpBtn = currentTree!.root.findByProps({ testID: "send-otp-btn" });
    await act(async () => {
      await sendOtpBtn.props.onPress();
    });

    expect(mockApi.requestOtp).toHaveBeenCalledWith("9000000001");

    // 3. Verify on OTP step
    const otpBanner = currentTree!.root.findByProps({ testID: "dev-otp-banner" });
    expect(otpBanner).toBeDefined();
    expect(allText({ root: otpBanner } as any)).toContain("DEMO worker account (local dev). Code: 123456");

    // 4. Autofill & verify
    const autofillOtpBtn = currentTree!.root.findByProps({ testID: "autofill-otp-btn" });
    await act(async () => {
      await autofillOtpBtn.props.onPress();
    });

    expect(mockApi.verifyOtp).toHaveBeenCalledWith("9000000001", "123456");
    expect(mockRouter.replace).toHaveBeenCalledWith("/partner/dashboard");
  });

  it("can return from OTP step to phone step via Change Phone", async () => {
    mockApi.requestOtp.mockResolvedValueOnce({
      success: true,
      cooldownSec: 30,
      demoAccount: true,
    });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const autofillPhoneBtn = currentTree!.root.findByProps({ testID: "autofill-demo-phone-btn" });
    await act(async () => {
      autofillPhoneBtn.props.onPress();
    });

    const sendOtpBtn = currentTree!.root.findByProps({ testID: "send-otp-btn" });
    await act(async () => {
      await sendOtpBtn.props.onPress();
    });

    // Now on OTP step
    expect(currentTree!.root.findByProps({ testID: "otp-input" })).toBeDefined();

    // Tap Change phone
    const changePhoneBtn = currentTree!.root.findByProps({ testID: "change-phone-btn" });
    await act(async () => {
      changePhoneBtn.props.onPress();
    });

    // Back on PHONE step
    expect(currentTree!.root.findByProps({ testID: "partner-phone-input" })).toBeDefined();
  });

  it("hides demo login button, credentials card, and dev OTP banner in production mode", async () => {
    process.env.NODE_ENV = "production";
    mockApi.getDemoConfig.mockResolvedValueOnce({ enabled: false });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });

    const text = allText(currentTree!);
    expect(text).not.toContain("LOCAL DEV TESTING");
    expect(text).not.toContain("Login as Demo Worker");
    expect(text).not.toContain("Autofill Demo Phone");
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-card" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-login-btn" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "autofill-demo-phone-btn" })).toHaveLength(0);
  });

  it("hides demo login button, credentials card, and dev OTP banner in production mode", async () => {
    mockApi.getDemoConfig.mockResolvedValueOnce({ enabled: false });

    await act(async () => {
      currentTree = renderer.create(<PartnerLoginScreen />);
    });
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    });

    const text = allText(currentTree!);
    expect(text).not.toContain("LOCAL DEV TESTING");
    expect(text).not.toContain("Login as Demo Worker");
    expect(text).not.toContain("Autofill Demo Phone");
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-card" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "demo-worker-login-btn" })).toHaveLength(0);
    expect(currentTree!.root.findAllByProps({ testID: "autofill-demo-phone-btn" })).toHaveLength(0);
  });
});
