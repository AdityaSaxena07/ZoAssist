import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { initialSecondsFor, secondsLeftAt, useOfferCountdown, type CountdownOffer } from "../lib/offer-countdown";

function Probe({ offer, active, onExpired }: { offer: CountdownOffer | null; active: boolean; onExpired?: () => void }) {
  const s = useOfferCountdown(offer, { active, ...(onExpired ? { onExpired } : {}) });
  return <Text>{s}</Text>;
}

function shown(tree: renderer.ReactTestRenderer): number {
  return Number(tree.root.findByType(Text).props.children);
}

describe("offer countdown", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-11-17T10:00:00Z"));
  });
  afterEach(() => jest.useRealTimers());

  it("prefers the server's remainingSeconds over expiresAt and the device clock", () => {
    // Device clock is 60 s ahead of the server: expiresAt already looks past.
    const offer = { bookingId: "B1", remainingSeconds: 30, expiresAt: "2026-11-17T09:59:30Z" };
    expect(initialSecondsFor(offer, Date.now())).toBe(30);
  });

  it("falls back to expiresAt when remainingSeconds is missing", () => {
    expect(initialSecondsFor({ bookingId: "B1", expiresAt: "2026-11-17T10:00:20Z" }, Date.now())).toBe(20);
    expect(initialSecondsFor({ bookingId: "B1" }, Date.now())).toBe(0);
  });

  it("derives time left from elapsed time, so a backgrounded app catches up", () => {
    expect(secondsLeftAt(45, 0, 0)).toBe(45);
    expect(secondsLeftAt(45, 0, 44_999)).toBe(1);
    expect(secondsLeftAt(45, 0, 120_000)).toBe(0);
  });

  it("ticks down while active and fires onExpired exactly once", () => {
    const onExpired = jest.fn();
    const offer = { bookingId: "B1", assignmentId: "A1", remainingSeconds: 3 };
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Probe offer={offer} active onExpired={onExpired} />);
    });
    expect(shown(tree)).toBe(3);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(shown(tree)).toBe(2);
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(shown(tree)).toBe(0);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("re-anchors to the server when a poll delivers a fresh copy of the offer", () => {
    const first = { bookingId: "B1", assignmentId: "A1", remainingSeconds: 40 };
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Probe offer={first} active />);
    });
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(shown(tree)).toBe(35);
    // Server says 33 s at the next poll (e.g. network latency): the server wins.
    act(() => {
      tree.update(<Probe offer={{ ...first, remainingSeconds: 33 }} active />);
    });
    expect(shown(tree)).toBe(33);
  });
});
