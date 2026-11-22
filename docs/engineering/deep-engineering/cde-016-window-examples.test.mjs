// Executable examples of the proposed contract, not imported by production.
// Run: node --test docs/engineering/deep-engineering/cde-016-window-examples.test.mjs
import { deepEqual } from "node:assert/strict";
import { test } from "node:test";

const minutes = (time) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};
const interval = (start, end) => [minutes(start), minutes(end)];

// Example policy only: 15-minute candidate grid anchored at midnight, integer
// IST minutes within one day, known duration, pairwise directional gaps.
function candidateStarts({ arrival, shift, duration, earliest, occupied = [], gap = () => 15 }) {
  const lower = Math.max(arrival[0], shift[0], earliest ?? 0);
  const upper = Math.min(arrival[1] - 1, shift[1] - duration);
  const candidates = [];
  for (let start = Math.ceil(lower / 15) * 15; start <= upper; start += 15) {
    const end = start + duration;
    if (occupied.every(([otherStart, otherEnd], index) =>
      end + gap("before", index) <= otherStart || otherEnd + gap("after", index) <= start
    )) {
      candidates.push(start);
    }
  }
  return candidates;
}

test("adjacent arrival windows can share a worker for short services", () => {
  const second = { arrival: interval("12:00", "15:00"), shift: interval("09:00", "15:00"), duration: 60 };
  deepEqual(candidateStarts({ ...second, occupied: [interval("09:00", "10:00")] })[0], minutes("12:00"));
  deepEqual(candidateStarts({ ...second, duration: 180, occupied: [interval("09:00", "12:00")] }), []);
});

test("the end of the customer arrival promise is exclusive", () => {
  deepEqual(candidateStarts({
    arrival: interval("09:00", "12:00"), shift: interval("12:00", "16:00"), duration: 60,
  }), []);
});

test("work can finish after the promised arrival window but not after the shift", () => {
  const job = { arrival: interval("09:00", "12:00"), duration: 60, earliest: minutes("11:40") };
  deepEqual(candidateStarts({ ...job, shift: interval("09:00", "13:00") }), [minutes("11:45")]);
  deepEqual(candidateStarts({ ...job, shift: interval("09:00", "12:30") }), []);
});

test("the transition gap is applied once, and can differ by direction", () => {
  const job = { arrival: interval("10:00", "11:00"), shift: interval("09:00", "13:00"),
    duration: 30, occupied: [interval("09:00", "10:00"), interval("11:00", "12:00")] };
  deepEqual(candidateStarts(job), [minutes("10:15")]);
  deepEqual(candidateStarts({ ...job, gap: (direction) => direction === "after" ? 30 : 15 }), []);
});

test("legacy full-window holds retain their occupied interval", () => {
  deepEqual(candidateStarts({
    arrival: interval("10:00", "12:00"), shift: interval("09:00", "16:00"), duration: 30,
    occupied: [interval("09:00", "12:00")],
  }), []);
});
