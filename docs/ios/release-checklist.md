# iOS app: binary release checklist

The iOS app (repo `uct-ios`) is a native shell that loads https://uctintelligence.com. A WEBSITE change
ships with the normal web deploy and needs none of this. This list is for a new **binary** (a new
native capability, a Capacitor/SDK bump, an icon, a permission, a store-listing change).

## Before the build
- [ ] `uct-ios` master is green (its own CI) and the version is bumped (marketing version + build number).
- [ ] Every new capability has a row in `docs/native_capabilities.json` (this repo) and the shell's
      fixture is updated under `tests/fixtures/`; `tests/test_native_contract.py` green on master.
- [ ] The previous bridge version still passes too (the N-1 fixture): members do not all update at once.
- [ ] New permission? Its purpose string is in Info.plist and the privacy manifest
      (`PrivacyInfo.xcprivacy`) lists any new required-reason API or SDK.
- [ ] Crash reporting: dSYMs upload in the build (Sentry, when armed) and the build's release name
      matches the marketing version.

## Build and TestFlight
- [ ] Codemagic (or the GitHub macOS job) builds the signed archive; nothing signed on a laptop.
- [ ] Internal TestFlight: run `docs/ios/device-checklist-10min.md` on one iPhone AND one iPad.
- [ ] The oldest supported iOS (the declared floor, iOS 16) opens Journal, Notebook and Charts
      without the route error boundary (old-WebKit globals: see CLAUDE.md, `iteratorGlobalFloor`).
- [ ] Crash-free sessions in TestFlight for at least 24 h with no new crash group.

## App Review readiness (re-check before EVERY submission)
- [ ] `GET /api/admin/app-review-check` (admin) is all green: the demo account signs in with no
      2-step prompt, is paid, verified, not admin, joystick hub off, has a watchlist and a note.
- [ ] The review notes carry the demo email and password (App Store Connect only, never the repo).
- [ ] Inside the app: no price, trial, subscribe button or link to buy anywhere
      (`tests/test_billing_mode_surfaces.py` green; spot-check Settings, Support, Journal, the paywall).
- [ ] Sign in with Apple / account deletion paths work if the build offers sign-up.
- [ ] Screenshots and the "What's New" text match this build.

## Release
- [ ] Phased release ON (7-day ramp), so a bad build reaches few members first.
- [ ] After it is live in the store: raise `APP_MIN_VERSION_IOS` ONLY if the old binary is broken or
      unsafe (it shows every older install a full-screen "update required"). Normal releases leave it.
- [ ] Watch for 48 h: the weekly scorecard's iOS rows (`GET /api/admin/client-scorecard?days=2`),
      client errors with `client: ios`, and the crash dashboard.

## Rolling back
- A website regression: revert the web PR as usual; the app picks it up on next launch.
- A binary regression: pause the phased release in App Store Connect; if the old binary must stop
  working, raise `APP_MIN_VERSION_IOS` (Railway `web` variable; read per request, no rebuild).
