# 10-minute device check: iPhone + iPad

Run on a real iPhone and a real iPad (TestFlight build, or the App Store build after a big web
change). Signed in as the App Review demo account or `bench@uctintelligence.internal`, never a member.
Each line: pass, or a note with a screenshot.

## Launch and shell (1 min)
- [ ] Cold launch to the Today screen in under ~3 s; no white flash; status bar readable.
- [ ] Kill and relaunch: still signed in.
- [ ] Airplane mode on, relaunch: the offline screen shows, not a blank page. Off again: it recovers.

## Navigation (2 min)
- [ ] Tab bar: Charts, Journal, Community, Options Flow, More each open; the active tab is marked.
- [ ] More opens the full menu; every row opens its page; back gesture (edge swipe) works.
- [ ] Nothing sits under the notch or the home indicator; no control is cut off in landscape (iPad).

## Core flows (4 min)
- [ ] Charts: change symbol and timeframe; pinch and pan; the chart keeps up with a finger.
- [ ] Journal: open a note, type a line, it saves; open a trade.
- [ ] Community: open a channel, scroll, post nothing.
- [ ] Options Flow: the tape loads and scrolls.
- [ ] Morning Wire: today's letter opens.
- [ ] Text fields do not zoom the page when tapped.

## Native pieces (2 min)
- [ ] Share from a chart or note opens the iOS share sheet.
- [ ] An external link opens in the in-app browser, and Done returns to the app.
- [ ] A download (CSV export) offers Save to Files.
- [ ] Notifications permission prompt appears once, with our wording.

## Money (1 min)
- [ ] Settings, Support, any paywall: no price, trial, subscribe button or link to buy.

## After
- [ ] Note the device, iOS version, app version and build in the PR or release notes.
