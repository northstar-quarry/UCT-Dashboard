## What changed

<!-- One or two sentences: what a member sees or what the server does differently. -->

## Parity: every app (CLAUDE.md "EVERY FEATURE REACHES MOBILE", docs/runbooks/one-change-everywhere.md)

All five clients load this website, so a web change reaches every one at deploy. Fill every row.

| Client | Status (works · n/a and why · broken + issue) | How checked |
|---|---|---|
| Browser, desktop width | | |
| Desktop app (uct-desktop) | | the app after a reload (it serves the new `build.json`) |
| iPhone (390 px, iOS app) | | `mobile webkit audit` phone390, simulator or device |
| iPad (iOS app, 1032 / 1376 px touch tier) | | `mobile webkit audit` ipadApp / ipadAppLandscape visual |
| Android app | | Chromium at 390 px (`tools/mobile_audit.py --engine chromium`), emulator or device |

- [ ] No new platform-name branch, or each one is annotated `parity:exempt <why>` / `parity:counterpart <where>` (`tests/test_platform_branch_parity.py`)
- [ ] Uses a native capability? `hasNativeCapability('…')` in `app/src/lib/nativeBridge.js`, and its `docs/native_capabilities.json` row decides desktop, iOS AND Android (`platforms` / `not_applicable` / `gap`)
- [ ] Needs a shell change? Which builds (desktop installer, iOS TestFlight, Android): linked shell PR(s); the web works without them
- [ ] Inside the phone apps: no price, trial, subscribe button or checkout link outside `PurchaseSurface` (`app/src/lib/billingMode.js`)
- [ ] Downloads, external links, mic / camera / photos go through the bridge helpers (save file, open external, the documented permission string)
- [ ] Speed: a speed change names the `client:` perf-beacon numbers it should move (browser, desktop, ios, android)

## Tests

<!-- What ran locally, what ran remotely (python tools/remote_tests.py ...), and how a new guard was proven able to fail. -->
