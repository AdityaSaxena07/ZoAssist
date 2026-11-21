import { nextJobAction } from "../lib/partner-next-action";

describe("nextJobAction", () => {
  it.each([
    ["ACCEPTED", "Start trip"],
    ["ASSIGNED", "Start trip"],
    ["EN_ROUTE", "Mark arrived"],
    ["ARRIVED", "Start service"],
    ["IN_PROGRESS", "Finish service"],
    ["COMPLETION_REQUESTED", "View job"],
    [undefined, "View job"],
  ])("%s → %s", (status, label) => {
    const a = nextJobAction(status as any);
    expect(a.label).toBe(label);
    expect(a.hint.length).toBeGreaterThan(10);
  });

  it("asks for the right code at the right step", () => {
    expect(nextJobAction("ARRIVED").hint).toMatch(/start code/);
    expect(nextJobAction("IN_PROGRESS").hint).toMatch(/end code/);
  });
});
