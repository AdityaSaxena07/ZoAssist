/** TSK-PAYMENT-WORKER-UX-001 · P1: the worker surface is decided by the serving origin, never a port. */
import { getAppRole, getCustomerWebUrl, isWorkerPath, openCustomerApp, workerHomePath } from "../lib/app-role";

jest.mock("react-native", () => ({ Platform: { OS: "web" } }));

describe("app role", () => {
  const w = globalThis as any;
  afterEach(() => {
    delete w.window;
  });

  it("defaults to the customer app", () => {
    w.window = {};
    expect(getAppRole()).toBe("customer");
  });

  it("is the worker app when the worker origin injects the marker", () => {
    w.window = { __ZOASSIST_APP_ROLE__: "worker", __ZOASSIST_CUSTOMER_WEB_URL__: "http://localhost:8081/" };
    expect(getAppRole()).toBe("worker");
    expect(getCustomerWebUrl()).toBe("http://localhost:8081");
  });

  it("classifies worker routes", () => {
    expect(isWorkerPath("/partner/login")).toBe(true);
    expect(isWorkerPath("/partner/dashboard")).toBe(true);
    expect(isWorkerPath("/")).toBe(false);
    expect(isWorkerPath("/(tabs)/home")).toBe(false);
    expect(isWorkerPath("/partnership")).toBe(false);
  });

  it("lands on dashboard with a session and login without", () => {
    expect(workerHomePath(true)).toBe("/partner/dashboard");
    expect(workerHomePath(false)).toBe("/partner/login");
  });

  it("leaves the worker origin for the customer app with a real cross-origin navigation", () => {
    const assign = jest.fn();
    w.window = { __ZOASSIST_APP_ROLE__: "worker", __ZOASSIST_CUSTOMER_WEB_URL__: "http://localhost:8081", location: { assign } };
    const router = { replace: jest.fn() };
    openCustomerApp(router);
    expect(assign).toHaveBeenCalledWith("http://localhost:8081/");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("uses in-app routing when there is no separate customer origin", () => {
    w.window = {};
    const router = { replace: jest.fn() };
    openCustomerApp(router);
    expect(router.replace).toHaveBeenCalledWith("/(tabs)/home");
  });
});
