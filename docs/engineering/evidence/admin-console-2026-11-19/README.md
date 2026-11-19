# Admin console browser evidence — 19 Nov 2026

**Captured with:** headless Google Chrome over the DevTools protocol (`cdp.mjs`, no dependencies).
**Backend:** the working tree on `:4200`, with `NODE_ENV=development` and `ZOASSIST_TEST_MODE=true`.
**Database:** a dedicated local `zoassist_e2e` database, cloned read-only from the local `zoassist`. No remote database or gateway was used.

## Files

| File | What it shows |
|---|---|
| `00-before-head-noninteractive.png` | The console at `d8822ce`. Clicking any tab did nothing (111 `script-src-attr` CSP violations). |
| `desktop-*.png`, `tablet-overview.png`, `phone-*.png` | The redesigned console at 1440×900, 834×1112 and 390×844. |
| `overlay-*.png` | The booking drawer and the coupon dialog. |
| `flow-*.png` | Screenshots from the mutation flows in `flows-phaseB.mjs`: a refund, a partner approval, payouts, the audit drawer, and coupon validation. |
| `sweep-phaseB.mjs` | Visits all 17 views and 15 overlays at three viewports. It records CSP violations, exceptions, console errors, failed or 4xx/5xx requests, page overflow, and the text `[object Object]`, `undefined` or `NaN`. |
| `flows-phaseB.mjs` | Runs 13 UI mutations. Each one is verified separately through the admin API. |

## Reproduce

```sh
node sweep-phaseB.mjs http://127.0.0.1:<port> <out-dir>
ADMIN_API_KEY=... node flows-phaseB.mjs http://127.0.0.1:<port> <out-dir>
```

The flows script writes data. Run it only against an isolated database.
