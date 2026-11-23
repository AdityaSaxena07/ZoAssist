# Stage 78: Operations Command Center P0 Emergency Siren & Live 300s SLA Countdown Engine Evidence

## Executive Summary
In compliance with **ZoAssist Master Specification Part 20.2 #1 & #2**, Stage 78 delivers the **Operations Command Center P0 Emergency Siren & Live 300-Second SLA Countdown Engine**. This implementation guarantees that emergency SOS emissions from customers or specialists are met with instantaneous visual and auditory alerts in the Admin Operations Console, accompanied by dynamic, client-side second-by-second countdown timers enforcing the strict 300-second (5-minute) triage SLA.

---

## Technical Architecture & Invariants Enforced

### 1. P0 Emergency Siren Beacon (Master Spec 20.2 #1)
- **Top Bar Integration:** Positioned between the breadcrumbs and global search bar in the admin console header (`#p0-siren-container`).
- **Visual Alert States:**
  - **Clean State (`unacknowledgedP0Count === 0`):** Element is completely hidden, zero layout shift, document title is default (`ZoAssist Operations`).
  - **Active Emergency State (`unacknowledgedP0Count > 0`):** Flashing beacon (`.p0-siren-beacon`) with pulsing red/amber border, rotating siren beacon icon (`🚨`), active P0 count badge (`P0 SOS (1)`), and urgency note (`Immediate Action Required`). Document title dynamically flashes: `🚨 [P0 EMERGENCY: N] ZoAssist Operations`.
  - **SLA Breached / Escalated State (`escalatedCount > 0`):** Transition to `.is-escalated` carrying higher-intensity strobe animation (`pulse-escalated` 0.6s) and `SLA BREACHED` badge.
- **Direct Navigation:** Clicking the beacon navigates immediately to `#/safety?status=REPORTED` for instant triage.

### 2. Synthesized Web Audio Auditory Siren
- **Zero External Assets:** Built using the native browser Web Audio API (`AudioContext`, `OscillatorNode`, `GainNode`). Eliminates audio asset download failures, CORS errors, or missing file latency.
- **Dual-Frequency Tone Modulation:** Alternates between **880 Hz (A5)** and **659.25 Hz (E5)** on a 400ms cycle using gentle sine synthesis at 0.08 gain.
- **Operator Audio Controls:**
  - Integrated `🔊 Mute` / `🔇 Unmute` toggle button directly within the topbar beacon.
  - Mute state persisted in browser `sessionStorage` (`zoassist_admin_siren_muted`).
  - Automatic `AudioContext` unlock on first user interaction in the admin portal.
  - **Auto-Silencing Guarantee:** The moment all open P0 safety incidents are acknowledged (`status = "ACKNOWLEDGED"`) or closed, the siren immediately disconnects and silences.

### 3. Dynamic Second-by-Second SLA Countdown Engine (Master Spec 20.2 #2)
- **Live 1-Second DOM Ticker:** Rather than waiting for the 15-second polling interval, a lightweight client-side ticker updates all `[data-sla-timer]` elements every second:
  $$\text{remaining} = \text{targetResponseSeconds} - \left\lfloor\frac{\text{now} - \text{triggeredAt}}{1000}\right\rfloor$$
- **Countdown Formatting:**
  - $\text{remaining} > 60\text{s}$: Displays `${m}m ${s}s left` with tone `warn`.
  - $0\text{s} < \text{remaining} \le 60\text{s}$: Displays `${s}s left` with tone `bad`.
  - $\text{remaining} \le 0\text{s}$: Displays `OVERDUE · ${m}m ${s}s past SLA` with tone `bad` and pulsing strobe.

---

## Test Verification Suite

### Automated Unit & Integration Tests (6/6 PASS)
Suite: `apps/backend/src/tests/safety-siren-and-sla-countdown.test.ts`
1. Emergency SOS telemetry ingestion (`POST /v1/safety/sos`) generates P0 incident with `targetResponseSeconds: 300`.
2. Exact mathematical calculation of `elapsedSeconds` and `targetRemainingSeconds` for active P0 incidents.
3. Automatic escalation classification (`isEscalated: true`, `targetRemainingSeconds: 0`) when elapsed time exceeds 300 seconds.
4. Global safety telemetry invariants (`unacknowledgedP0Count`, `escalatedCount`, `targetResponseSeconds: 300`).
5. Acknowledgment mutation (`POST /v1/admin/safety/incidents/:id/acknowledge`) transitions status to `ACKNOWLEDGED`, sets `acknowledgedAt`, and drops `unacknowledgedP0Count` to 0.
6. RBAC floor: `READONLY_ANALYST` is rejected with HTTP 403 when attempting incident mutations.

Full regression across safety suites:
- `safety-incidents.test.ts`: **19/19 PASS**
- `safety-duty-eviction-and-ephemeral-tracking.test.ts`: **5/5 PASS**
- `safety-siren-and-sla-countdown.test.ts`: **6/6 PASS**
- **Total:** **30/30 safety tests green**.

---

## Chrome DevTools Protocol (CDP) Browser Verification

Live verification was executed against running backend on port 4000 and Headless Chrome CDP on port 9222.
Script: `docs/engineering/evidence/safety-siren-war-room/verify-safety-siren-sla.mjs`

| Verification Step | Target Surface | Key Assertions | Status |
| :--- | :--- | :--- | :--- |
| **Step 1: Baseline Clean Portal** | Desktop 1440x900 | Siren beacon hidden, title `"ZoAssist Operations"` | **PASS** |
| **Step 2: Emergency SOS Emission** | Live Ingestion + Beacon | Siren beacon expands, title updates to `🚨 [P0 EMERGENCY: 1]`, siren icon active | **PASS** |
| **Step 3: Live SLA Countdown** | Safety Table `#sf-table` | `.sla-timer` ticks down every second (`4m 59s` -> `4m 56s`) | **PASS** |
| **Step 4: Operator Audio Controls** | `.siren-mute-btn` | Mute toggle updates button to `🔇 Unmute` and persists in sessionStorage | **PASS** |
| **Step 5: Incident Acknowledgment** | Drawer Mutation | Operator acknowledges incident; beacon auto-hides; title restores to normal | **PASS** |
| **Step 6: Escalated SLA on Mobile** | Mobile 390x844 | Beacon displays `.is-escalated` strobe; declares `SLA BREACHED`; 0 horizontal overflow | **PASS** |

### Visual Artifacts Captured
1. Active P0 Siren Beacon Desktop: `docs/engineering/evidence/safety-siren-war-room/p0-siren-beacon-active-desktop.png`
2. Live SLA Countdown Table: `docs/engineering/evidence/safety-siren-war-room/p0-sla-countdown-table.png`
3. Silenced Beacon Post-Acknowledgment: `docs/engineering/evidence/safety-siren-war-room/p0-siren-silenced-acknowledged.png`
4. Escalated SLA on Mobile Viewport: `docs/engineering/evidence/safety-siren-war-room/p0-siren-mobile-escalated.png`
