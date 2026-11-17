import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";

const mockReplace = jest.fn();
let mockNavState: { key?: string } | undefined;
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  useRootNavigationState: () => mockNavState,
}));

import { useRedirectWhen } from "../lib/partner-redirect";

function Probe({ when }: { when: boolean }) {
  useRedirectWhen(when, "/partner/login");
  return null;
}

describe("useRedirectWhen", () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockNavState = undefined;
  });

  it("waits for the root navigator before redirecting (cold start must not crash)", () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Probe when />);
    });
    expect(mockReplace).not.toHaveBeenCalled();

    mockNavState = { key: "root-1" };
    act(() => tree.update(<Probe when />));
    expect(mockReplace).toHaveBeenCalledWith("/partner/login");
    act(() => tree.unmount());
  });

  it("does nothing while the condition is false", () => {
    mockNavState = { key: "root-1" };
    act(() => {
      renderer.create(<Probe when={false} />);
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
