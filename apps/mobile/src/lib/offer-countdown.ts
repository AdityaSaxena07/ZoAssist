import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Countdown for a partner job offer. Display only: the server decides when an
 * offer expires and rejects late acceptance; this keeps the on-screen timer honest.
 *
 * The timer is anchored to the server-computed `remainingSeconds` at the moment the
 * offer arrives, not to `expiresAt` versus the phone's clock, so a phone whose clock
 * is wrong still shows the right time left. Every dashboard poll delivers a fresh
 * offer object, which re-anchors the timer to the server. The value is recomputed
 * from elapsed time on each tick, so it stays correct after the app was backgrounded.
 */

export interface CountdownOffer {
  bookingId: string;
  assignmentId?: string;
  remainingSeconds?: number;
  expiresAt?: string;
}

/** Seconds the server said were left when the offer was received. */
export function initialSecondsFor(offer: CountdownOffer, receivedAtMs: number): number {
  if (typeof offer.remainingSeconds === "number" && Number.isFinite(offer.remainingSeconds)) {
    return Math.max(0, Math.round(offer.remainingSeconds));
  }
  // Older payloads without remainingSeconds: fall back to the absolute expiry.
  const expMs = offer.expiresAt ? new Date(offer.expiresAt).getTime() : NaN;
  return Number.isFinite(expMs) ? Math.max(0, Math.round((expMs - receivedAtMs) / 1000)) : 0;
}

/** Seconds left now, given when the offer was received and what the server said then. */
export function secondsLeftAt(initialSeconds: number, receivedAtMs: number, nowMs: number): number {
  const elapsed = Math.max(0, Math.floor((nowMs - receivedAtMs) / 1000));
  return Math.max(0, initialSeconds - elapsed);
}

/** Identity of an offer across polls (polls replace the object, not the offer). */
export function offerKey(offer: CountdownOffer | null | undefined): string | null {
  return offer ? `${offer.assignmentId ?? ""}:${offer.bookingId}` : null;
}

/**
 * Returns the seconds left for `offer`, ticking once a second while `active`.
 * Calls `onExpired` once per offer when the countdown reaches zero.
 */
export function useOfferCountdown(
  offer: CountdownOffer | null | undefined,
  options: { active: boolean; onExpired?: () => void },
): number {
  const { active, onExpired } = options;

  // Re-anchor whenever a new offer object arrives (each poll carries fresh server time).
  const anchor = useMemo(() => {
    if (!offer) return null;
    const receivedAt = Date.now();
    return { receivedAt, initial: initialSecondsFor(offer, receivedAt), key: offerKey(offer) };
  }, [offer]);

  const [, setTick] = useState(0);
  const expiredKeyRef = useRef<string | null>(null);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  const secondsLeft = anchor ? secondsLeftAt(anchor.initial, anchor.receivedAt, Date.now()) : 0;

  useEffect(() => {
    if (!active || !anchor) return;
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [active, anchor]);

  useEffect(() => {
    if (!active || !anchor || secondsLeft > 0) return;
    if (expiredKeyRef.current === anchor.key) return;
    expiredKeyRef.current = anchor.key;
    onExpiredRef.current?.();
  }, [active, anchor, secondsLeft]);

  return secondsLeft;
}
