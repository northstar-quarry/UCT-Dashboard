## What changed

<!-- One or two sentences: what a member sees or what the server does differently. -->

## Parity: browser / desktop app / iOS app (CLAUDE.md "EVERY FEATURE REACHES MOBILE")

| Client | Status (works · n/a and why · broken + issue) | How checked |
|---|---|---|
| Browser, desktop width | | |
| Browser, phone 390 px and tablet 820 px | | screenshot or `tools/mobile_audit.py` output |
| Desktop app (uct-desktop) | | |
| iOS app (uct-ios) | | `mobile webkit audit` check, simulator or device |

- [ ] Works at 390 px and 820 px (the `mobile webkit audit` check: quality gate, visual diff, phone budgets)
- [ ] Inside the phone app: no price, trial, subscribe button or checkout link outside `PurchaseSurface` (`app/src/lib/billingMode.js`)
- [ ] Uses a native capability? Which one (`hasNativeCapability('…')` in `app/src/lib/nativeBridge.js`), declared in `docs/native_capabilities.json` with its web fallback
- [ ] Needs a NEW native capability (a new iOS binary)? Queued in `uct-ios/docs/RESUME-HERE.md`; the web works without it
- [ ] Downloads, external links, mic / camera / photos go through the bridge helpers (save file, open external, the documented permission string)
- [ ] Speed: a speed change names the `client: ios` perf-beacon number it should move

## Tests

<!-- What ran locally, what ran remotely (python tools/remote_tests.py ...), and how a new guard was proven able to fail. -->
