# One change, every app: browser, desktop app, iPhone, iPad, Android

Owner rule, 2026-12-20: *"any and all changes to functionality and everything that I make to the desktop app are
also made on the iPhone and Android app."* This runbook is how that holds by default, and how drift gets caught.

## 1. The one fact everything follows from

All four apps load this website:

| App | Shell repo | What it loads |
|---|---|---|
| Browser | none | `https://uctintelligence.com` |
| Desktop app (Windows) | `unchartedterritory5995-cyber/uct-desktop` (Electron) | the same site, in its own window |
| iPhone + iPad app | `northstar-quarry/uct-ios` (Capacitor, WKWebView) | the same site |
| Android app | `northstar-quarry/uct-ios` (Capacitor, `android/`) | the same site |

So **a website change ships to every app on deploy**, with no installer and no store update. The apps can only
drift apart in two places:

1. **A branch in the site on which app it runs in** (`isDesktopApp()`, `isMobileApp()`, `nativePlatform()`,
   `html[data-native]`, a user-agent test). Rail: `tests/test_platform_branch_parity.py`.
2. **A native capability one shell has and another lacks** (a bridge method in the Electron preload or in
   `window.uctNative`). Rail: `tests/test_native_contract.py` + `docs/native_capabilities.json`.

A third thing can break one app without any branch: **layout**. The iPhone is 390 px wide and the iPad app gets the
touch tier at 1032 / 1376 px. Rail: the `mobile webkit audit` lane (section 5).

## 2. Which kind of change is this?

| You changed | Reaches | Build to cut | Store review |
|---|---|---|---|
| Website code (`app/src`, `api/`) | browser + desktop + iPhone + iPad + Android, at the next deploy | none | none |
| A desktop shell file (`uct-desktop/src/main`, `src/preload`) | desktop app only | desktop installer: `node scripts/release.mjs` in uct-desktop (auto-updates installed apps; members restart from the site's "Restart to update" toast) | none |
| An iOS shell file (`uct-ios/ios`, `native/uct-shell/ios`, `bridge/`, `shell/`) | iPhone + iPad only | Codemagic `ios` workflow -> TestFlight -> App Store | Apple App Review |
| An Android shell file (`uct-ios/android`, `native/uct-shell/android`, `bridge/`, `shell/`) | Android only | `android.yml` / Codemagic Android build -> Play Console | Google Play review |
| `uct-ios/bridge/uctNative.js` or `shell/` | BOTH phone apps | both phone builds | both |

**Prefer the website.** A feature built in the site reaches all five clients at once. Put something in a shell
only when the web platform cannot do it (push, Face ID, haptics, the share sheet, the desktop tray, pop-out windows).

## 3. Adding or changing a native capability (the parity decision)

A capability is a named group of bridge methods (`native-push`, `biometric`, `before-quit`, ...). Order of work:

1. **Shell PR** adds the methods and lists the capability in its `contract/bridge*.json` (uct-ios: both
   `bridge.json` and `bridge.android.json`; each phone capability is in exactly one of `capabilities` /
   `unsupported` / `conditional`, with a reason; uct-ios `scripts/check-contract.mjs` enforces that).
2. **Website PR** vendors it: `python tools/sync_native_contracts.py --write --ref ios=<branch>` (or
   `--ref desktop=<branch>`), then adds or edits the row in `docs/native_capabilities.json`:
   * `platforms`: the shells that have it;
   * `not_applicable`: `{shell: reason}` where it makes no sense (a PC has no haptic motor);
   * `gap`: `{shell: reason and where it is queued}` where it SHOULD exist and does not yet;
   * `web_fallback`: what a browser member gets.
   `tests/test_native_contract.py` fails until **every** shell is decided. This is the moment the question "what do
   the other apps get?" is answered, in review, in one file.
3. Site code calls it only through `app/src/lib/nativeBridge.js` (`hasNativeCapability('x')` and the helpers there),
   never by platform name. A desktop-only method goes through `app/src/lib/desktopBridge.js`.
4. **The shell PR merges after the website PR.** Each shell's CI (`scripts/check-site-parity.mjs`) compares its
   contract with this repo's master copy and the ledger, and fails while the site has not vendored and decided it.
5. Release the shell build (section 2). The site must keep working with the OLDER shell already installed:
   everything degrades through `hasNativeCapability` returning false. iOS versions ever shipped are frozen in
   `tests/fixtures/native_bridge_history/` (`tests/test_native_bridge_history.py`).

`python tools/sync_native_contracts.py --check` says whether the three vendored copies equal the shells' `main`.

## 4. A platform branch in the site

Prefer, in this order: no branch (one behaviour everywhere) > a layout tier (`@media`, the touch tier <= 1024 px)
> a capability (`hasNativeCapability`) > a platform name. When a platform name really is right (the phone app must
not show prices; pop-out windows exist only on desktop), annotate it in the code:

```js
// parity:exempt pop-out windows exist only in the desktop app
if (isDesktopApp()) placeWindow(name)

// parity:counterpart phones get PhoneAppUpdate (App.jsx) + openAppStore
if (hasDesktopFeature('app-update')) showRestartToast()
```

The annotation sits on the line or within the 3 lines above. Branches that existed on 2026-12-20 are counted and
classified in `docs/platform_branches.json` (exact counts; lower the count when you remove one).

## 5. Layout on phone and iPad (two WebKit lanes)

* **`mobile changed-surface gate`** (`.github/workflows/mobile-changed-surface.yml`, BLOCKING for the routes you
  changed). `tools/mobile_changed_surface.py` maps the diff to member routes (App.jsx's route table + the import
  graph; a change to the shell, the build or the gate itself = every route), builds the PR, boots it in the sandbox,
  signs in, and audits those routes in WebKit at iPhone 390, iPad app 1032x1376 and iPad app 1376x1032. It fails on
  horizontal overflow, an uncaught page error, a page it could not measure, or more overlapped / clipped controls
  than `docs/test-data/mobile-webkit/changed-surface-baseline.json` records (a new page: zero). See what it would
  audit before pushing: `python tools/mobile_changed_surface.py routes --base origin/master`.
* **`mobile webkit audit`** (`.github/workflows/mobile-webkit-audit.yml`, advisory): every route at iPhone 390 and
  iPad 820, axe-core, a ratchet over old debt, visual diffs at phone / tablet / desktop 1440 / iPad app portrait and
  landscape, and phone byte budgets.

Android is a Chromium web view: the same layout as Chromium at 390 px (`tools/mobile_audit.py --engine chromium`).
Run either locally with `tools/mobile_audit.py` (CLAUDE.md "Mobile audit harness").

## 6. Forcing an update (minimum versions)

| App | Knob | Where | Effect |
|---|---|---|---|
| iPhone / iPad | `APP_MIN_VERSION_IOS` | Railway `web` variable, read per request (`api/services/app_config.py`, `GET /api/app/config`) | an older app shows a full-screen "Update UCT" screen with an App Store button |
| Android | `APP_MIN_VERSION_ANDROID` | same | same, Play Store |
| Desktop | `APP_MIN_VERSION_DESKTOP` (+ `APP_STORE_URL_DESKTOP`) | same (`min_version.desktop`) | the page shows the same full-screen screen in EVERY installed desktop shell (`PhoneAppUpdate.jsx`): "Restart to update" once the app has the update, else "Download the latest version"; a 0.1.22+ shell also fetches the update at once at launch (`checkMinShell`) |

Raise a minimum ONLY when an old binary is broken or unsafe (`docs/ios/release-checklist.md`). A malformed value is
ignored (never locks anyone out).

## 7. App Review: what may change server-side with no new binary

Allowed through a website deploy, at any time (the app is a shell for this site; members expect the site to evolve):
content, data, layout, bug fixes, and new features **within the app's existing purpose** (a trading research app).

Not allowed without a new binary and review (Apple guideline 2.5.2 / 3.3.2; Google Play's device and network abuse
policy):

* hidden or dormant features switched on later only inside the app, or features that differ from what review saw
  in a way that changes the app's purpose;
* downloading executable code into the app (the site's own JS running in the web view is fine; a plug-in system that
  changes what the app is, is not);
* **any purchase path inside the phone apps**: no price, trial, subscribe button or checkout link
  (`PurchaseSurface`, `app/src/lib/billingMode.js`, `tests/test_billing_mode_surfaces.py`). Payments come later as
  Apple IAP (v1.1) and a US web link (v1.2), each through review. The desktop app sells exactly as the website does.
* Whop links (the separate live trading group) are hidden in the phone apps.
* **Posts from X (Twitter) are not shown in the phone apps** (`showXPosts()`, `app/src/lib/xPosts.js`,
  `tests/test_x_posts_surfaces.py`; owner decision 2026-12-29, guideline 5.2.2: they reach us through SocialData, an
  independent service). The rule is plain code and must stay that way: a setting or a flag that turned them on inside
  the app would be exactly the "switched on later" case above (guideline 2.3.1). Showing them takes the
  permission, a new binary and review. The server holds the same rule for the answers a model writes (UCT Agent,
  AI Search, Compass): `x_posts_allowed(request)`, `api/services/x_posts.py`, read from the `UCTApp/ios|android`
  marker in the `User-Agent` header and nothing else (`tests/test_x_posts_server.py`, `tests/test_x_posts_compass.py`).
  The routes that carry the posts themselves (`/api/tweets/*`, the post rows of `/api/company-news/*` and
  `/api/news-catalysts/*`) answer a phone app in their normal shape, empty of posts (`tests/test_x_posts_routes.py`).

A deploy during App Review is fine: the shell shows "Updating UCT, back in under 2 minutes" and retries.

## 8. The parity matrix (2026-12-20)

### 8a. Bridge capabilities (machine-checked: `docs/native_capabilities.json`)

| Capability | Desktop | iPhone / iPad | Android | Browser gets |
|---|---|---|---|---|
| window-state | yes | n/a: one full-screen window | n/a | document visibility |
| before-quit (desk docking) | yes | n/a: OS kills apps with no quit handshake; no pop-out windows | n/a | beforeunload |
| desk-visibility (idle mode) | yes | n/a: OS suspends the web view | n/a | visibilityState pauses polls |
| site-events (telemetry) | yes | yes | yes | nothing |
| app-update | yes (restart to update) | yes (min version + App Store) | yes | reload |
| disk-space | yes | n/a: device store is desktop-only | n/a | no floor |
| lake-mirror, lake-index (DT1, OFF) | yes | n/a: multi-GB on-disk history | n/a | server lake |
| native-push | **GAP, narrowed** (0.1.22): alerts arrive while the app runs, window closed to the tray included (`alert-notify`); none once QUIT | yes (APNs) | conditional: only a build with `google-services.json` reports it; sender `api/services/fcm.py` inert until `FCM_SERVICE_ACCOUNT_JSON` + `FCM_PROJECT_ID` (#5589) | Web Push |
| biometric (Face ID lock) | n/a: Windows sign-in | yes | yes | password |
| haptics | n/a | yes | yes | none |
| share | n/a: copy link | yes | yes | navigator.share / copy |
| saveFile | n/a: Electron download is native | yes | yes | `<a download>` |
| openExternal | n/a: shell already opens the system browser | yes | yes | window.open |
| status-bar | n/a: shell colours its own title bar | yes | yes | theme-color |
| billing-mode (no sales) | n/a: desktop sells as web | yes | yes | sells |
| badge | yes (0.1.22): taskbar overlay + tray tooltip | yes | n/a: no badge API on Android | none |
| alert-notify | yes (0.1.22): the shell shows each alert once across tabs; a click brings the desk forward and routes in place | n/a: push | n/a: push | Notification API toast / Web Push |
| quick-actions | yes (0.1.22): Windows Jump List (Search, Alerts, Today, Charts) + `onOpenPath`; no recent symbols yet | yes | yes | none |
| session-keeper | n/a: cookie in Electron profile | yes | yes | 30-day cookie |
| widgets (Home Screen) | n/a: no Home Screen | yes | yes | Today page / PWA icon |
| share-target | n/a: paste or the browser extension | yes | yes | PWA share_target |
| notification-actions (View chart / Dismiss / Snooze 1 hour on an alert notification) | yes (0.1.23): the toast draws the same buttons from the bell row's `actions`; the shell runs Dismiss / Snooze on the member's session (`POST /api/alerts/action`) | yes (bridge v6) | conditional: with FCM, like native-push | click opens the alert; bell has Mark read |
| live-activity (the lock-screen watch: one ticker with price, change and distance to the alert level) | n/a: no Lock Screen surface on a PC | yes (bridge v7): a Live Activity, Lock Screen + Dynamic Island, iOS 16.2+ | yes (bridge v7): one silent ongoing notification, no foreground service | no control is drawn; the chart, the watchlist and the price alert itself |
| store-review (the store's rating sheet after a success; the site picks the moment, `lib/reviewPrompt.js`) | n/a: distributed outside a store | yes (bridge v8): `AppStore.requestReview`, our cap 120 days / 3 a year | yes (bridge v8): Play In-App Review | nothing asked |
| text-size (the phone's text size, clamped, on the type tokens; `lib/systemTextSize.js`) | n/a: page zoom scales text and layout together | yes (bridge v8): Dynamic Type | yes (bridge v8): font scale, WebView textZoom pinned to 100 | the browser's zoom |
| status-bar-tap (tap the iOS status bar: the page scrolls its top-most scroller to the top; `onStatusBarTap` in `lib/nativeBridge.js`, handled by `lib/statusBarTap.js` from Layout) | n/a: no status bar (Home / Ctrl+Home, the scrollbar) | yes (bridge v9): Capacitor SystemBars `statusTap`; `statusBar.setStyle` also sets the keyboard's appearance | n/a: no such gesture (a tap there opens the notification shade) | the tab bar's tap-the-active-tab |
| key-commands (the iPad's hold-Command shortcut list: Search Cmd-K, the tab bar's tabs Cmd-1..5; `setNativeKeyCommands` / `onNativeKeyCommand` in `lib/nativeBridge.js`, sent by `components/mobile/AppTabBar.jsx`) | n/a: the desktop app's own menu and the browser own Cmd/Ctrl+digits; Ctrl/Cmd+K and / are the page's keys there | yes (bridge v10): UIKeyCommands from `UCTBridgeViewController`, a press back as `keyCommand` | n/a: no overlay a page can add to; Ctrl+K, Ctrl+1..5 and / reach the page as keydowns | the page's own keys (shortcut registry `palette.toggle`, `app.search`, `app.tab`), with no list |
| orientation (full-screen chart turns landscape; `lockLandscape` / `unlockOrientation`, the phone chart's full-screen door in `MobileChartsApp.jsx`) | n/a: a resizable window has no orientation | yes (bridge v11): `requestGeometryUpdate` on iPhone; refused on iPad (it rotates freely) | yes (bridge v11): `setRequestedOrientation` sensor-landscape + hidden system bars | the CSS full screen, plus the Fullscreen API and `screen.orientation.lock` where the browser allows |
| offline-snapshot (an offline cold start opens the last Today / watchlists / chart read-only, stamped with its time; `lib/offlineSnapshot.js`, `components/mobile/OfflineSnapshotWriter.jsx`; per account, cleared at sign-out and account deletion) | n/a: the desktop app keeps its own device store | yes (bridge v11): Application Support, excluded from backup, complete file protection | yes (bridge v11): `noBackupFilesDir` | the browser's offline page (no service worker by charter) |

### 8b. Shell-only features with no site involvement (not in any contract)

| Feature | Desktop | iPhone / iPad | Android |
|---|---|---|---|
| Tabs in the title bar, new-tab page, tab rename/reorder | yes | n/a: the site's bottom tab bar is the navigation | n/a |
| Pop-out chart windows, desk restore, window placement per monitor | yes | n/a | n/a |
| Tray residency, open at login | yes (ON from 0.1.22; `UCT_DESKTOP_TRAY=0` opts out) | n/a (OS app lifecycle) | n/a |
| App menu (Edit roles, Keyboard shortcuts, Copy Diagnostics, Send crash reports, Reset app data) | yes (shortcuts + crash opt-out from 0.1.24) | n/a; diagnostics via Sentry | n/a |
| Zoom keys; F5 / Ctrl+R reload; Ctrl+F find in page (a page's own Ctrl+F, e.g. the note editor's, wins); Ctrl+/ the shortcuts list | yes (reload / find / list from 0.1.24; the list's website rows are CI-checked against `shortcutRegistry.js`) | n/a: pinch; hardware-keyboard keys are the site's (lane R2) | n/a: pinch; same |
| Microphone consent (voice) | yes (consent gate) | Info.plist string | manifest permission |
| Offline / outage screen with retry | yes (error page) | yes ("Updating UCT") | yes |
| Crash reporting | Crashpad minidumps to Sentry (the website's project, `client=desktop`, member opt-out; 0.1.24) + enum telemetry | Sentry Cocoa | Sentry (Android) |
| Back / predictive back | Alt+Left / Alt+Right | n/a (no system Back) | system Back goes back in the page while it can, otherwise the system's predictive back-to-home (uct-ios lane D3) |
| Themed (monochrome) launcher icon | n/a | iOS makes the tinted variant itself | yes, Android 13+ (uct-ios lane D3) |
| Auto-update | yes (electron-updater) | App Store | Play Store |
| Minimum-version gate | yes (section 6) | yes | yes |
| Deep links / universal links | n/a | apple-app-site-association (after enrollment) | assetlinks.json |

### 8c. Known drift (2026-12-20)

Fixed in the PR that added this runbook (with #5589, which landed the same Android contract and the FCM sender first):
the Android contract copy was still the empty v1 stub (uct-ios ships v3); the desktop copy lacked `lake-mirror` /
`lake-index`; the ledger decided no app beyond the ones that had the capability; the PR template and CLAUDE.md named
only "the iOS app"; the mobile audit never measured a control inside `<main>` (the page scroller) for clipping or
overlap, and could not see a page that pans sideways inside `<main>` (`pageScrollX`, new).

Closed 2026-12-21 (Lane D, desktop 0.1.22 + this site): the desktop min-version gate (section 6), alerts with the window
closed (tray residency + `alert-notify`), the taskbar badge, the Jump List (`quick-actions`), and the desktop app's
`UCTApp/desktop/<semver>` user agent (Active sessions said nothing for a desktop session; now "UCT desktop app 0.1.22",
and "UCT desktop app" for an older shell through Electron's own marker).

Open, not small: (2) Android push is built but dark: it needs the Firebase project (`google-services.json` in the Android build, `FCM_*` vars on `web`); (3) desktop has no
alerts once QUIT (by design, like Slack / Discord desktop); (5) three `capability-candidate` branches in
`docs/platform_branches.json` (orb tuck CSS and FloatingOrb keyed on the phone APP where the mobile browser has the
same layout; SoundPicker's redundant `isMobileApp()`; webPush.js reading `window.uctDesktop` directly).

Closed 2026-12-22 (Lane W, desktop 0.1.23 + this site): (6) desktop alert notifications have the phone apps' buttons
(`notification-actions`, no method on any shell). `GET /api/alerts` serves each row's `actions`
(`app_alert_actions.for_bell_row`, the same `describe` the pushes use), AlertBell hands them to the shell, and the shell
draws Electron toast `actions` and POSTs Dismiss / Snooze to `POST /api/alerts/action` (the cookie twin of the phones'
scoped `/api/app/alerts/action`; both call `perform`). An older shell drops `actions` and shows the toast as before.
