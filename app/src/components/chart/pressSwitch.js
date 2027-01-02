// app/src/components/chart/pressSwitch.js
//
// ⚡⚡ (2026-12-28, the chart-speed sprint, lane 2 "Press: one frame": DESIGN A of the press profile) THE PRESS'S SWITCHES.
// A press on a row takes one of two paths: every chart of the group SWAPS to a hidden layer that already drew the row
// (handler 4 ms typical), or the board writes the symbol and React renders the widgets (25 ms, three commits). Design A
// moves presses from the second path to the first. Each of its changes has its own switch here, so one can be measured,
// and taken away, without the others.
//
//   FRESHEN, THEN SWAP   localStorage 'uct.press.freshen'   build VITE_PRESS_FRESHEN
//     A press to a row whose hidden layer DREW the row and is only behind the store (refused 'stale', its re-render
//     waiting) runs that re-render in the press and swaps (hooks/handoffGroups decideGroupShow, chart/useDoubleBuffer).
//   THE HEADER'S FIT WHEN THE HIDDEN LAYER DRAWS   localStorage 'uct.press.earlyFit'   build VITE_PRESS_EARLY_FIT
//     A hidden pane on a layer a list row aimed reads its header's fit in the task its chart drew the row in, so the
//     click that shows it reads no layout (chart/pane/earlyFit, chart/pane/useRowLadder `earlyNow`).
//     ⭐ ON FOR EVERYONE since 2026-12-29 (`resolvePressSwitchOn`, below). The referee's runs on #6671: at 3x CPU clicks
//     within 16 ms 67% and 73% with it against 16% and 12% without; at normal speed no difference in input wait.
//     '0' in the browser's key turns it off there; VITE_PRESS_EARLY_FIT=0 turns it off for every browser that has not
//     set the key; and THE SERVER'S KILL turns it off everywhere, over a member's own '1': CHART_SPEED_ENABLED=0
//     (lib/chartSpeed.js, the cookie `uct_chart_speed=0`), from the next page load, with no deploy.
//   THE EXTENDED 1h CHART'S HOURS ARE COUNTED   localStorage 'uct.press.extHour'   build VITE_PRESS_EXT_HOUR
//     (2026-12-30) That chart's candles are the clock's hours (04:00 ... 19:00 ET). Every other intraday chart's copy is counted
//     against the clock before a switch shows it; this one's was not, so a copy the page had read three hours earlier was
//     shown with three closed candles missing (utils/marketSession, data/barStore/prefetch `_bucketsBehind`).
//     ⭐ ON FOR EVERYONE, with the same ways back as the header's fit: '0' in the key, VITE_PRESS_EXT_HOUR=0, the server's kill.
//     'all' (the key or the build; off): a hidden chart's copy of today is asked the clock at every intraday timeframe, not at
//     that one alone (prefetch `savedHold`).
//   TODAY'S CANDLE WHEN A MEMBER COMES BACK TO A TICKER   localStorage 'uct.press.dayReturn'   build VITE_PRESS_DAY_RETURN
//     (2026-12-30) A daily, weekly or monthly chart the server had answered earlier in this page's life was shown at once, however
//     old: read at 15:40 and pressed at 17:05 it was drawn with 15:40's close, and the day's own came in after it. An answer from
//     before the last close is asked again first (data/deviceStore/fresh answeredDayBehind, data/barStore/prefetch `_dayBehind`). In
//     the session nothing waits: today's candle takes the newer price the page already holds (chart/useBarSnapshotBars).
//     ⭐ ON FOR EVERYONE, with the same ways back as the header's fit: '0' in the key, VITE_PRESS_DAY_RETURN=0, the server's kill.
//   THE DEVICE'S WHOLE COPY ENDS THE DAILY HOLD   localStorage 'uct.press.wholeCopy'   build VITE_PRESS_WHOLE_COPY
//     (the dates lane) A D / W / M switch held for its bars is shown when a device copy lands that says it is the ticker's
//     WHOLE series, however short of the view, instead of at the hold's 400 ms timer (hooks/useSymbolHandoff `ready`; the
//     mark is readable in the landing's own wake: data/barStore/persist `_deviceHit`).
//   A COPY THAT REACHES BACK TO THE LISTING IS WHOLE   localStorage 'uct.press.wholeName'   build VITE_PRESS_WHOLE_NAME
//     A 5m to 1h copy whose first regular-session bar is the one the device's pack names, of a symbol listed that day, paints
//     at once however few rows it holds, also when its rows are the server's (data/barStore/persist heldFromListing).
//     ⭐ ON FOR EVERYONE since 2026-12-30, under the server's kill, as the early fit.
//   ...AND ONE THAT BEGINS ON THE LISTING DAY, THE LAKE HOLDING NOTHING OLDER   localStorage 'uct.press.listingDay' ('0' off)
//     (2027-01-01) Named by the pack or not (the same function). ⭐ ON FOR EVERYONE, under the server's kill; no build value.
//   AN INDEX'S COPY IS JUDGED BY WHEN THE SERVER READ IT   localStorage 'uct.press.indexClock'   build VITE_PRESS_INDEX_CLOCK
//     Its day counts as final 45 minutes after the close, a stock's 5, and is asked for twice more that evening (data/barStore/indexFeed.js `daySettleMs`,
//     `dayAgainMs`). In the session its answer from before the open is asked again first (`dayOpensMs`), and later one more than five minutes old (`dayGoodMs`;
//     'open' in the key, or in the build, leaves that one out): the page has no price of an index. And:
//     (2026-12-30) The server says nothing of the tail of SPX, NDX, RUT, DJX or VIX, so outside regular hours every press on one asked
//     again, and VIX, 15 minutes late at its source, could show a candle still being made as finished. The answer's own `refreshed_at`
//     settles both (data/barStore/indexFeed.js). ⭐ ON FOR EVERYONE, under the server's kill, as the early fit.
//   THE BAR THAT CLOSED A MOMENT AGO IS NOT WAITED FOR   localStorage 'uct.press.turn'   build VITE_PRESS_TURN
//     (2026-12-30) In the first seconds after a bar closes no answer can prove it, so a switch to a name that had not printed held the
//     old chart to its 4 s guard and then showed the very rows it had held (data/barStore/prefetch `_justTurned`). They are shown at
//     once now; the bar comes when it lands. ⭐ ON FOR EVERYONE, under the server's kill, as the early fit.
//   A TIMEFRAME PRESS SHOWS THE HIDDEN CHART OF A YOUNG TICKER TOO   localStorage 'uct.press.tfShort' ('0' off)
//     (2027-01-01) One whose whole series has fewer bars than the view (useDoubleBuffer `decide`, 'view-short'), as a ticker press does.
//     ⭐ ON FOR EVERYONE, under the server's kill; no build value.
//   TWO COPIES THAT DISAGREE ON THE PRICES WAIT FOR THE SERVER   localStorage 'uct.press.priceDispute'   build VITE_PRESS_PRICE_DISPUTE
//     (2026-12-30) A chart can be drawn from the device's copy or from one saved in this browser. After a split one of the two can hold
//     the old prices (ZNB: eight times too high), and nothing here says which: neither is drawn before the server has answered
//     (data/barStore/reducer `_disputes`). ⭐ ON FOR EVERYONE, with the same ways back as the header's fit.
//   THE SAME PICTURE FROM OTHER ROWS   localStorage 'uct.press.samePicture'   build VITE_PRESS_SAME_PICTURE
//     A hidden layer whose rows differ from the store's only in rows its regular-hours view never draws swaps
//     (chart/samePicture, asked by doubleBuffer flipDecision). ⭐ ON FOR EVERYONE since 2026-12-30, with the early fit's ways back:
//     a stored '0' for one browser, VITE_PRESS_SAME_PICTURE=0 for every browser that has stored nothing, and the server's
//     kill (lib/chartSpeed) for all, over a member's own '1'.
//   A DAILY CHART OF A TICKER THAT HAS NOT TRADED TODAY   localStorage 'uct.press.quietDaily'   build VITE_PRESS_QUIET_DAILY
//     (the dates lane) The device's daily copy is shown at the press, without a candle of today, when the device says the server
//     holds none and a second witness agrees (data/barStore/quietDaily.js). '1' = that rule; 'word' = the device's word alone.
//   A TYPED TEXT'S FIRST COMPLETIONS   localStorage 'uct.press.nameAhead'   no build variable
//     From the second letter on their copies are read from this computer into the page's memory (data/deviceStore/aheadMemory). No
//     server is asked and nothing is shown. Off under the server's chart-speed kill and the device store's.
//   THE BUILD'S MARK ON A DAILY COPY   localStorage 'uct.press.dayMark'   ON for everyone: '0' turns it off in this browser
//     (the dates lane, 2026-12-29) A device's daily copy that ends before the last session paints at once when the nightly build named
//     it the server's whole daily (data/barStore/status.deviceDayProvenOf). No build variable. Its way
//     back for everyone is the server's chart-speed kill (lib/chartSpeed, CHART_SPEED_ENABLED=0), an open page's too; the key lets
//     one browser be compared with the others.
//   THE DEVICE'S COPY KEEPS ITS WORD WHEN OTHER SAVED ROWS JOIN IT   localStorage 'uct.press.deviceWord'   (no build variable)
//     (2027-01-01) While a name is typed, the nightly file's rows of it (this browser's own storage) join the device's copy. Two of its words
//     were lost then, and the chart waited for the server: that an hour without a candle outside the day session is no hole (data/barStore/
//     reducer `localHoleFrom`; on an extended chart nearly every stock has one), and, in the session, that the name has not traded since its
//     newest candle (data/barStore/prefetch `_deviceSettled`; outside the session it held already).
//   THE DEVICE'S COPY DECIDES ABOUT ITS OWN SPAN   localStorage 'uct.press.deviceSpan'   (no build variable)
//     (2027-01-02) The next step of the one above: a candle that only the nightly file has (most are another vendor's of before 2026-12-11, without
//     a trade) no longer joins the device's copy of both sessions where that copy, the server's own answer of last night, has none. It was
//     drawn until the answer took it away, or it made the chart wait for that answer (data/barStore/reducer `withoutFileAlone`).
//   ...AND SO DOES ITS COPY OF REGULAR HOURS   localStorage 'uct.press.deviceRegular'   (no build variable)
//     (2027-01-02) The same for the charts of regular hours (5m, 1h, D). With a running candle the nightly file's values stood in place of the
//     copy's from the moment the chart subscribed until the server's answer changed them back.
//   ...ALSO AGAINST AN ANSWER SAVED ON AN EARLIER VISIT   localStorage 'uct.press.deviceSaved'   (no build variable)
//     (2027-01-02) A name opened before has its answer of that day in this browser. Where the server has corrected a candle since, and the copy, built
//     after the save, has it right, the old candle came back on screen until the answer, and the daily chart of a name that did not trade on
//     the last day went empty. As the weekly charts do since 2026-12-23: the younger of the two looks at the server counts.
//   WHILE NO SESSION RUNS, NO CHART WAITS FOR A CANDLE THAT CANNOT EXIST   localStorage 'uct.press.offHours'   (no build variable)
//     (2026-12-31) In the first minutes after midnight in New York the clock took yesterday's 23:xx for the newest finished candle, so every
//     copy counted as short and a timeframe press waited for the server (utils/marketSession expectedLatestCompletedBar). And a device copy
//     complete through the close counted as short once the history files had joined it, for a name whose last trade was hours before that close
//     (data/barStore/prefetch `_deviceSettled`).
//     A coin's server proves nothing: what its newest answer lacks is not there (prefetch `_coinSaid`; without that a coin with no trade in its
//     last candle stood 4 s).
//     A coin's chart shows every hour, whatever its board's setting: the switch reads the chart's own 1h copy and counts all its candles.
//     And a coin has no session: by the stocks' clock it was shown without its newest candles from 20:00 to 04:00 and all weekend. At every
//     hour it is judged, and asked ahead, as at noon (utils/symbolSession `sessionFor`).
//     ⭐ ON FOR EVERYONE: '0' in the key turns it off for that browser, the server's kill for everybody.
//   A COPY THE SERVER REFUSED IS READ AGAIN AS A FIRST VISIT READS IT   localStorage 'uct.press.refusedCopy'   (no build variable)
//     (2026-12-31) Only while no chart on screen shows it: data/barStore/network `_refusedUnseen`. On for everyone; its ways back are the
//     two above.
//   THE SAME, FOR EXTENDED HOURS AND D / W / M   localStorage 'uct.press.samePictureWide'   build VITE_PRESS_SAME_PICTURE_WIDE
//     (chart/samePicture). Under the same kill.
//   A HOVER'S OWN DRAWING IS NOT A BUSY PAGE   localStorage 'uct.press.ownDraw'   build VITE_PRESS_OWN_DRAW
//     On a board of up to three linked charts, the long frame that drew a hovered row's hidden charts no longer holds the
//     server's answer for them back past the click (chart/pressBoard `noteRowDrawn`). Under the same kill.
//   WORK FOR A TICKER THE MEMBER HAS LEFT   localStorage 'uct.press.leftWork'   build VITE_PRESS_LEFT_WORK
//     (2026-12-30, the dates lane) Background work for tickers already left no longer piles up: the saves to the device stand in
//     one bounded line (data/barStore/saveLine), and the loads and saved-copy reads of a ticker's history end 5 s after the last
//     chart left it (lib/leftWork). Memory, not press time: on a slow PC the page grew from 750 to 2,140 MB over 200 clicks.
//     ⭐ ON FOR EVERYONE, with the early fit's ways back: '0' in the key, VITE_PRESS_LEFT_WORK=0, the server's kill.
//   ONE TICKER CHANGED IN A GRID RENDERS ONE CHART   localStorage 'uct.grid.axisKeep'   build VITE_GRID_AXIS_KEEP
//     (2026-12-30) The Multi Chart grid's shared price-axis width lasts (chart/axisFitContext createKeptAxisShare) instead of being made
//     again for every ticker, which rendered and redrew all its charts. Read when the grid opens.
//     ⭐ ON FOR EVERYONE since 2026-12-31, with the early fit's ways back: '0' in the key, VITE_GRID_AXIS_KEEP=0, the server's kill.
//   THE GRID'S COLUMN STANDS STILL WHILE SOMEBODY LOOKS   localStorage 'uct.grid.axisStill'   (no build variable)
//     (2027-01-01) When the widest ticker leaves the Multi Chart grid, the lasting share's column keeps its width and narrows at a
//     quiet moment (20 s without input, or the page in the background): asked afresh at the press, it moved the new picture. On for
//     everyone; '0' turns it off in this browser, and the server's kill in every one. Read when the grid opens.
//   THE TICKER TYPED INTO A GRID'S CELL IS DRAWN BEFORE ENTER   localStorage 'uct.grid.typedLayer'   build VITE_GRID_TYPED_LAYER
//     (2026-12-30) The Multi Chart cell with the keyboard holds the grid's one hidden chart (charts/grid/gridTypedLayer), as a linked
//     board's hidden charts do: Enter shows it when the double buffer's own proofs allow. Only with the lasting axis share above on.
//     Read when the grid opens.
//     ⭐ ON FOR EVERYONE since 2026-12-31, with the early fit's ways back: '0' in the key, VITE_GRID_TYPED_LAYER=0, the server's kill.
//   A CLICKED ROW IS MARKED RIGHT AFTER THE CHARTS' PICTURE   localStorage 'uct.press.rowAfter'   (no build constant)
//     (2027-01-01) An arrow's row always was; a click's two rows were rendered and painted in the very frame that shows the charts (pages/Watchlists
//     onRowSelect). On a slow PC drawing plus screen took 63 ms after a click and 50 after an arrow. ⭐ ON FOR EVERYONE, under the server's kill.
//   A MEMBER WHO DRAGGED THE PRICE SCALE GETS THE PREPARED CHART TOO   localStorage 'uct.press.handScale'   (no build constant)
//     (2027-01-02) A ticker or timeframe press lets go of the dragged range and keeps its proportions; the hidden chart is now put the same
//     way, and shown (doubleBuffer `scaleStands`, StockChart restoreView). Once dragged, the scale had turned every later press on that
//     chart into the full redraw, through reloads too. ⭐ ON FOR EVERYONE: '0' in the key turns it off for that browser, the server's
//     kill for everybody.
//   A TICKER PRESS IN A REPLAY GETS THE PREPARED CHART TOO   localStorage 'uct.press.replayDay'   (no build constant)
//     (2027-01-02) Change-date mode was made instant on 2026-11-27; the step bar of 2026-12-08 reports it as a running replay, and every press
//     in it was the full redraw again. Only ▶ (playing) refuses now; the hidden chart must be cut at the very candle shown
//     (doubleBuffer `viewBlocked`, flipDecision `shown`). ⭐ ON FOR EVERYONE: '0' in the key turns it off for that browser, the
//     server's kill for everybody.
//   ENTER IN A GRID'S CELL SHOWS THE HIDDEN CHART IN THE PRESS'S OWN FRAME   localStorage 'uct.grid.ownFrame'   (no build constant)
//     (2026-12-31) The cell swaps to its hidden chart in the key's own task (hooks/useSymbolHandoff swapInPress), as a linked board's
//     charts do, instead of after React's second render, one or two screen frames later. Only where the typed layer above is.
//     ⭐ ON FOR EVERYONE: '0' in the key turns it off for that browser, the server's kill for everybody.
//   A TYPED DATE'S CHART IS DRAWN BEFORE ENTER   localStorage 'uct.press.dateSwap'   (no build constant)
//     (2027-01-01) The hidden chart takes the front's ticker at the date typed into the date box, once that date's candles are on the
//     page, and Enter shows it when it is proved to be that date, that width and the store's candles (chart/useDoubleBuffer
//     `dateDraft`, doubleBuffer dateViewParity). Anything less is the jump as it was. Meanwhile the next ticker is not held.
//     ⭐ ON WHERE THE DEVICE REPORTS 8 GB OR MORE (doubleBuffer reportsBigMemory; less, or nothing, as Safari and Firefox: today's
//     jump): '0' in the key turns it off for that browser, the server's kill for everybody.
//   (The swap's catch-up after the paint, `uct.press.lateCatchUp`, was deleted on 2026-12-29: it moved 5 swaps of 783.)
//
// ⛔ OFF UNLESS ASKED FOR, every switch here but the ones marked ON: no member gets a change until its count test and the
// scoreboard say so. Per browser: localStorage '<key>' = '1' turns it on, '0' turns it off, and either wins over the
// build. Build time: VITE_... = '1' turns it on for every browser that has not set the key. Anything else: off. Read
// once a page.
// (Each key is read by NAME, never through a parameter: the settings census resolves a storage key from the call that
// names it. lib/persistence/persistenceManifest.test.js; the same shape as conflationSwitch.js.)

import { chartSpeedKilled, deviceStoreKillSeen } from '../../lib/chartSpeed'

export const PRESS_FRESHEN_KEY = 'uct.press.freshen'

/** Pure: a press switch from the browser's stored value and the build's constant. */
export function resolvePressSwitch({ stored = null, buildConst } = {}) {
  if (stored === '1') return true
  if (stored === '0') return false
  return buildConst === '1' || buildConst === 1 || buildConst === true
}

let _buildFreshen
try { _buildFreshen = import.meta.env.VITE_PRESS_FRESHEN } catch { _buildFreshen = undefined }

function _storedFreshen() {
  try { return globalThis.localStorage?.getItem(PRESS_FRESHEN_KEY) ?? null } catch { return null }
}

let _freshen = null
/** Does a press bring a drawn, stale hidden layer current and swap to it (design A, part 1)? */
export function pressFreshenOn() {
  if (_freshen === null) _freshen = resolvePressSwitch({ stored: _storedFreshen(), buildConst: _buildFreshen })
  return _freshen
}
/** Tests: force the switch (null re-reads it). */
export function __setPressFreshenForTests(v) { _freshen = v === null || v === undefined ? null : !!v }

export const PRESS_EARLY_FIT_KEY = 'uct.press.earlyFit'

let _buildEarlyFit
try { _buildEarlyFit = import.meta.env.VITE_PRESS_EARLY_FIT } catch { _buildEarlyFit = undefined }

function _storedEarlyFit() {
  try { return globalThis.localStorage?.getItem(PRESS_EARLY_FIT_KEY) ?? null } catch { return null }
}

/** Pure: a press switch that is ON FOR EVERYONE unless turned off. The browser's stored value wins both ways ('0' off,
 *  '1' on); with none, the build's constant turns it off for every browser that has not set the key ('0'); anything
 *  else, unset and empty included: on. */
export function resolvePressSwitchOn({ stored = null, buildConst } = {}) {
  if (stored === '0') return false
  if (stored === '1') return true
  return !(buildConst === '0' || buildConst === 0 || buildConst === false)
}

let _earlyFit = null
/** Does a row-aimed hidden pane fit its header in the task its chart drew the row in (design A, part 3)? On unless the
 *  browser or the build turned it off.
 *  ⭐ THE SERVER'S KILL WINS, over a member's own '1' and over the build: CHART_SPEED_ENABLED=0 (lib/chartSpeed.js; read
 *  once a page there, as this is). The shape of data/barStore/minuteFeedSwitch.js. */
export function pressEarlyFitOn() {
  if (chartSpeedKilled()) return false
  if (_earlyFit === null) _earlyFit = resolvePressSwitchOn({ stored: _storedEarlyFit(), buildConst: _buildEarlyFit })
  return _earlyFit
}
/** Tests: force the switch (null re-reads it). */
export function __setPressEarlyFitForTests(v) { _earlyFit = v === null || v === undefined ? null : !!v }

export const PRESS_EXT_HOUR_KEY = 'uct.press.extHour'

let _buildExtHour
try { _buildExtHour = import.meta.env.VITE_PRESS_EXT_HOUR } catch { _buildExtHour = undefined }

function _storedExtHour() {
  try { return globalThis.localStorage?.getItem(PRESS_EXT_HOUR_KEY) ?? null } catch { return null }
}

/** Pure: '1' (on, the default) | 'all' | null (off), from the browser's stored value and the build's constant. */
export function resolvePressExtHour({ stored = null, buildConst } = {}) {
  if (stored === '1' || stored === 'all') return stored
  if (!resolvePressSwitchOn({ stored, buildConst })) return null
  return buildConst === 'all' ? 'all' : '1'
}

let _extHour
/** This page's value: '1' | 'all', or null: off (the browser, the build, or the server's kill, which wins over both). */
export function pressExtHourMode() {
  if (chartSpeedKilled()) return null
  if (_extHour === undefined) _extHour = resolvePressExtHour({ stored: _storedExtHour(), buildConst: _buildExtHour })
  return _extHour
}
/** Are the closed candles a held copy lacks counted on the clock's hours for the extended 1h chart? */
export function pressExtHourOn() { return pressExtHourMode() !== null }
/** Tests: force the key's value ('0' | '1' | 'all'; null reads it again); the kill still wins. */
export function __setPressExtHourForTests(v) { _extHour = v === null || v === undefined ? undefined : resolvePressExtHour({ stored: v }) }

export const PRESS_DAY_RETURN_KEY = 'uct.press.dayReturn'

let _buildDayReturn
try { _buildDayReturn = import.meta.env.VITE_PRESS_DAY_RETURN } catch { _buildDayReturn = undefined }

function _storedDayReturn() {
  try { return globalThis.localStorage?.getItem(PRESS_DAY_RETURN_KEY) ?? null } catch { return null }
}

let _dayReturn = null
/** Is a D / W / M answer from before the last close asked again before it is shown, and, in the session, today's candle drawn with the
 *  newer price the page holds? On unless the browser or the build turned it off; never under the server's kill (chartSpeedKilled). */
export function pressDayReturnOn() {
  if (chartSpeedKilled()) return false
  if (_dayReturn === null) _dayReturn = resolvePressSwitchOn({ stored: _storedDayReturn(), buildConst: _buildDayReturn })
  return _dayReturn
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDayReturnForTests(v) { _dayReturn = v === null || v === undefined ? null : !!v }

export const PRESS_PRICE_DISPUTE_KEY = 'uct.press.priceDispute'

let _buildPriceDispute
try { _buildPriceDispute = import.meta.env.VITE_PRESS_PRICE_DISPUTE } catch { _buildPriceDispute = undefined }

function _storedPriceDispute() {
  try { return globalThis.localStorage?.getItem(PRESS_PRICE_DISPUTE_KEY) ?? null } catch { return null }
}

let _priceDispute = null
/** Does a chart wait for the server when the device's copy and a saved one disagree on the prices? On unless the browser or the build
 *  turned it off; never under the server's kill (chartSpeedKilled). */
export function pressPriceDisputeOn() {
  if (chartSpeedKilled()) return false
  if (_priceDispute === null) _priceDispute = resolvePressSwitchOn({ stored: _storedPriceDispute(), buildConst: _buildPriceDispute })
  return _priceDispute
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressPriceDisputeForTests(v) { _priceDispute = v === null || v === undefined ? null : !!v }

export const PRESS_WHOLE_COPY_KEY = 'uct.press.wholeCopy'

let _buildWholeCopy
try { _buildWholeCopy = import.meta.env.VITE_PRESS_WHOLE_COPY } catch { _buildWholeCopy = undefined }

function _storedWholeCopy() {
  try { return globalThis.localStorage?.getItem(PRESS_WHOLE_COPY_KEY) ?? null } catch { return null }
}

let _wholeCopy = null
/** Is a held D / W / M switch shown when the device's whole copy lands, not at the hold's timer? */
export function pressWholeCopyOn() {
  if (_wholeCopy === null) _wholeCopy = resolvePressSwitch({ stored: _storedWholeCopy(), buildConst: _buildWholeCopy })
  return _wholeCopy
}
/** Tests: force the switch (null re-reads it). */
export function __setPressWholeCopyForTests(v) { _wholeCopy = v === null || v === undefined ? null : !!v }

export const PRESS_WHOLE_NAME_KEY = 'uct.press.wholeName'

let _buildWholeName
try { _buildWholeName = import.meta.env.VITE_PRESS_WHOLE_NAME } catch { _buildWholeName = undefined }

function _storedWholeName() {
  try { return globalThis.localStorage?.getItem(PRESS_WHOLE_NAME_KEY) ?? null } catch { return null }
}

let _wholeName = null
/** Is a held copy that reaches back to the symbol's listing whole, whoever's rows it holds (data/barStore/persist
 *  heldFromListing)? On unless the browser or the build turned it off; never under the server's kill (chartSpeedKilled). */
export function pressWholeNameOn() {
  if (chartSpeedKilled()) return false
  if (_wholeName === null) _wholeName = resolvePressSwitchOn({ stored: _storedWholeName(), buildConst: _buildWholeName })
  return _wholeName
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressWholeNameForTests(v) { _wholeName = v === null || v === undefined ? null : !!v }

export const PRESS_LISTING_DAY_KEY = 'uct.press.listingDay'

let _listingDay = null
/** The same of a copy that begins on the listing day, by the daily series and the lake's index (persist.heldFromListing)? On unless the
 *  browser turned it off; never under the server's kill. */
export function pressListingDayOn() {
  if (chartSpeedKilled()) return false
  if (_listingDay === null) { try { _listingDay = globalThis.localStorage?.getItem(PRESS_LISTING_DAY_KEY) !== '0' } catch { _listingDay = true } }
  return _listingDay
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressListingDayForTests(v) { _listingDay = v ?? null }

export const PRESS_INDEX_CLOCK_KEY = 'uct.press.indexClock'

let _buildIndexClock
try { _buildIndexClock = import.meta.env.VITE_PRESS_INDEX_CLOCK } catch { _buildIndexClock = undefined }

function _storedIndexClock() {
  try { return globalThis.localStorage?.getItem(PRESS_INDEX_CLOCK_KEY) ?? null } catch { return null }
}

let _indexClock = null
/** Is an index name's held copy judged by when the server read its source (data/barStore/indexFeed.js)? On unless the browser or the
 *  build turned it off; never under the server's kill (chartSpeedKilled). */
export function pressIndexClockOn() {
  if (chartSpeedKilled()) return false
  if (_indexClock === null) _indexClock = resolvePressSwitchOn({ stored: _storedIndexClock(), buildConst: _buildIndexClock })
  return _indexClock
}
/** Pure: is an index's day good for five minutes in the session (data/barStore/indexFeed.js dayGoodMs)? Not where the key, or with none the build, says 'open'. */
export const resolvePressIndexDay = ({ stored = null, buildConst } = {}) => stored === '1' || (stored !== 'open' && buildConst !== 'open')

let _indexDay = null
/** ...on this page: a part of the index clock, so never without it. */
export function pressIndexDayOn() {
  if (_indexDay === null) _indexDay = resolvePressIndexDay({ stored: _storedIndexClock(), buildConst: _buildIndexClock })
  return _indexDay && pressIndexClockOn()
}
/** Tests: force the switch (null re-reads it; 'open': on without that part); the kill still wins. */
export function __setPressIndexClockForTests(v) { _indexClock = v === null || v === undefined ? null : !!v; _indexDay = v === null || v === undefined ? null : v !== 'open' }

export const PRESS_TURN_KEY = 'uct.press.turn'

let _buildTurn
try { _buildTurn = import.meta.env.VITE_PRESS_TURN } catch { _buildTurn = undefined }

function _storedTurn() {
  try { return globalThis.localStorage?.getItem(PRESS_TURN_KEY) ?? null } catch { return null }
}

let _turn = null
/** May a switch show a chart without the bar that closed a moment ago (data/barStore/prefetch `_justTurned`)? Never under the
 *  server's kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1' and the build's. */
export function pressTurnOn() {
  if (chartSpeedKilled()) return false
  if (_turn === null) _turn = resolvePressSwitchOn({ stored: _storedTurn(), buildConst: _buildTurn })
  return _turn
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressTurnForTests(v) { _turn = v === null || v === undefined ? null : !!v }

export const PRESS_TF_SHORT_KEY = 'uct.press.tfShort'

let _tfShort = null
/** Does a timeframe press show the finished hidden chart of a ticker whose WHOLE series is shorter than the view (useDoubleBuffer)? On unless the
 *  browser turned it off; never under the server's kill. */
export function pressTfShortOn() {
  if (chartSpeedKilled()) return false
  if (_tfShort === null) { try { _tfShort = globalThis.localStorage?.getItem(PRESS_TF_SHORT_KEY) !== '0' } catch { _tfShort = true } }
  return _tfShort
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressTfShortForTests(v) { _tfShort = v ?? null }

export const PRESS_SAME_PICTURE_KEY = 'uct.press.samePicture'

let _buildSamePicture
try { _buildSamePicture = import.meta.env.VITE_PRESS_SAME_PICTURE } catch { _buildSamePicture = undefined }

function _storedSamePicture() {
  try { return globalThis.localStorage?.getItem(PRESS_SAME_PICTURE_KEY) ?? null } catch { return null }
}

let _samePicture = null
/** Is a hidden layer current when every bar its regular-hours view DRAWS is the store's (chart/samePicture)? Never under
 *  the server's kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1' and the build's. */
export function pressSamePictureOn() {
  if (chartSpeedKilled()) return false
  if (_samePicture === null) _samePicture = resolvePressSwitchOn({ stored: _storedSamePicture(), buildConst: _buildSamePicture })
  return _samePicture
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressSamePictureForTests(v) { _samePicture = v === null || v === undefined ? null : !!v }

export const PRESS_QUIET_DAILY_KEY = 'uct.press.quietDaily'

let _buildQuietDaily
try { _buildQuietDaily = import.meta.env.VITE_PRESS_QUIET_DAILY } catch { _buildQuietDaily = undefined }

function _storedQuietDaily() {
  try { return globalThis.localStorage?.getItem(PRESS_QUIET_DAILY_KEY) ?? null } catch { return null }
}

let _quietDaily = null
/** Which rule shows a daily chart of a ticker that has not traded today at the press: 'off' (none), 'two' (the device's word and a
 *  second witness) or 'word' (the word alone: this browser only, never the build). */
export function pressQuietDaily() {
  if (_quietDaily === null) {
    const stored = _storedQuietDaily()
    _quietDaily = stored === 'word' ? 'word' : resolvePressSwitch({ stored, buildConst: _buildQuietDaily }) ? 'two' : 'off'
  }
  return _quietDaily
}
/** Tests: force the switch ('off' | 'two' | 'word'; null re-reads it). */
export function __setPressQuietDailyForTests(v) { _quietDaily = v ?? null }

export const PRESS_DAY_MARK_KEY = 'uct.press.dayMark'

function _storedDayMark() {
  try { return globalThis.localStorage?.getItem(PRESS_DAY_MARK_KEY) ?? null } catch { return null }
}

let _dayMark = null
/** Is the build's mark on a device's daily copy believed? Yes, unless this browser says '0', the server's chart-speed kill was in
 *  the cookies at the page's load (both read once a page), or a kill has been seen since (a plain boolean: lib/chartSpeed). */
export function pressDayMarkOn() {
  if (_dayMark === null) _dayMark = resolvePressSwitchOn({ stored: _storedDayMark() }) && !chartSpeedKilled()
  return _dayMark && !deviceStoreKillSeen()
}
/** Tests: force the switch (null re-reads it). */
export function __setPressDayMarkForTests(v) { _dayMark = v === null || v === undefined ? null : !!v }

export const PRESS_OFF_HOURS_KEY = 'uct.press.offHours'

function _storedOffHours() {
  try { return globalThis.localStorage?.getItem(PRESS_OFF_HOURS_KEY) ?? null } catch { return null }
}

let _offHours = null
/** Is a chart outside its session judged by that session's last close alone (utils/marketSession expectedLatestCompletedBar), a device copy
 *  there by its own word, whatever older candles joined it (data/barStore/prefetch `_deviceSettled`), and a coin as one that is always in
 *  its session (utils/symbolSession `sessionFor`)? Yes, unless the
 *  browser turned it off; never under the server's kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1'. */
export function pressOffHoursOn() {
  if (chartSpeedKilled()) return false
  if (_offHours === null) _offHours = resolvePressSwitchOn({ stored: _storedOffHours() })
  return _offHours
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressOffHoursForTests(v) { _offHours = v === null || v === undefined ? null : !!v }

export const PRESS_DATE_SWAP_KEY = 'uct.press.dateSwap'

function _storedDateSwap() {
  try { return globalThis.localStorage?.getItem(PRESS_DATE_SWAP_KEY) ?? null } catch { return null }
}

let _dateSwap = null
/** Is a date typed into a chart's date box drawn on the hidden chart before Enter (chart/useDoubleBuffer `dateDraft`)? Yes, unless the
 *  browser turned it off; never under the server's kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1'. */
export function pressDateSwapOn() {
  if (chartSpeedKilled()) return false
  if (_dateSwap === null) _dateSwap = resolvePressSwitchOn({ stored: _storedDateSwap() })
  return _dateSwap
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDateSwapForTests(v) { _dateSwap = v === null || v === undefined ? null : !!v }

export const PRESS_DEVICE_WORD_KEY = 'uct.press.deviceWord'

function _storedDeviceWord() {
  try { return globalThis.localStorage?.getItem(PRESS_DEVICE_WORD_KEY) ?? null } catch { return null }
}

let _deviceWord = null
/** Does the device's copy keep its word when other saved rows join it: on which candles exist in the span it covers (data/barStore/reducer
 *  `localHoleFrom`), and, in the session too, on how far it is complete (data/barStore/prefetch `_deviceSettled`)? Yes, unless the browser
 *  turned it off; never under the server's kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1'. */
export function pressDeviceWordOn() {
  if (chartSpeedKilled()) return false
  if (_deviceWord === null) _deviceWord = resolvePressSwitchOn({ stored: _storedDeviceWord() })
  return _deviceWord
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDeviceWordForTests(v) { _deviceWord = v === null || v === undefined ? null : !!v }

export const PRESS_DEVICE_SPAN_KEY = 'uct.press.deviceSpan'

function _storedDeviceSpan() {
  try { return globalThis.localStorage?.getItem(PRESS_DEVICE_SPAN_KEY) ?? null } catch { return null }
}

let _deviceSpan = null
/** Does a candle that only the nightly file has stay out where the device's copy of both sessions speaks (data/barStore/reducer
 *  `withoutFileAlone`)? Yes, unless the browser turned it off; never under the server's kill (lib/chartSpeed chartSpeedKilled), over a
 *  browser's own '1'. */
export function pressDeviceSpanOn() {
  if (chartSpeedKilled()) return false
  if (_deviceSpan === null) _deviceSpan = resolvePressSwitchOn({ stored: _storedDeviceSpan() })
  return _deviceSpan
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDeviceSpanForTests(v) { _deviceSpan = v === null || v === undefined ? null : !!v }

export const PRESS_DEVICE_REGULAR_KEY = 'uct.press.deviceRegular'

function _storedDeviceRegular() {
  try { return globalThis.localStorage?.getItem(PRESS_DEVICE_REGULAR_KEY) ?? null } catch { return null }
}

let _deviceRegular = null
/** Does the device's copy of regular hours (5m, 1h, D) keep its own candles where the nightly file's land on it (data/barStore/reducer
 *  `withoutFileAlone`)? Yes, unless the browser turned it off; never under the server's kill (lib/chartSpeed chartSpeedKilled), over a
 *  browser's own '1'. */
export function pressDeviceRegularOn() {
  if (chartSpeedKilled()) return false
  if (_deviceRegular === null) _deviceRegular = resolvePressSwitchOn({ stored: _storedDeviceRegular() })
  return _deviceRegular
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDeviceRegularForTests(v) { _deviceRegular = v === null || v === undefined ? null : !!v }

export const PRESS_DEVICE_SAVED_KEY = 'uct.press.deviceSaved'

function _storedDeviceSaved() {
  try { return globalThis.localStorage?.getItem(PRESS_DEVICE_SAVED_KEY) ?? null } catch { return null }
}

let _deviceSaved = null
/** Does the device's intraday or daily copy keep its own candles where an answer this browser saved before the copy's pack was built lands on it
 *  (data/barStore/persist `_beforeBuild`)? Yes, unless the browser turned it off; never under the server's kill (lib/chartSpeed
 *  chartSpeedKilled), over a browser's own '1'. */
export function pressDeviceSavedOn() {
  if (chartSpeedKilled()) return false
  if (_deviceSaved === null) _deviceSaved = resolvePressSwitchOn({ stored: _storedDeviceSaved() })
  return _deviceSaved
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressDeviceSavedForTests(v) { _deviceSaved = v === null || v === undefined ? null : !!v }

export const PRESS_REFUSED_COPY_KEY = 'uct.press.refusedCopy'

function _storedRefusedCopy() {
  try { return globalThis.localStorage?.getItem(PRESS_REFUSED_COPY_KEY) ?? null } catch { return null }
}

let _refusedCopy = null
/** Is an intraday copy the server's answer refused (its history changed since) read again as a first visit reads it, while no chart on screen
 *  shows it (data/barStore/network `_refusedUnseen`)? Yes, unless the browser turned it off; never under the server's
 *  kill (lib/chartSpeed chartSpeedKilled), over a browser's own '1'. */
export function pressRefusedCopyOn() {
  if (chartSpeedKilled()) return false
  if (_refusedCopy === null) _refusedCopy = resolvePressSwitchOn({ stored: _storedRefusedCopy() })
  return _refusedCopy
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressRefusedCopyForTests(v) { _refusedCopy = v === null || v === undefined ? null : !!v }

export const PRESS_NAME_AHEAD_KEY = 'uct.press.nameAhead'

function _storedNameAhead() {
  try { return globalThis.localStorage?.getItem(PRESS_NAME_AHEAD_KEY) ?? null } catch { return null }
}

let _nameAhead = null
/** Are the copies of a typed text's first completions read a letter early (data/deviceStore/aheadMemory)? Only in a browser that
 *  says '1' (until it is timed against today's), and never once one of the two kills was seen. */
export function pressNameAheadOn() {
  if (_nameAhead === null) _nameAhead = resolvePressSwitch({ stored: _storedNameAhead() })
  return _nameAhead && !chartSpeedKilled() && !deviceStoreKillSeen()
}
/** Tests: force the switch (null re-reads it); a kill still wins. */
export function __setPressNameAheadForTests(v) { _nameAhead = v === null || v === undefined ? null : !!v }

export const PRESS_SAME_PICTURE_WIDE_KEY = 'uct.press.samePictureWide'

let _buildSamePictureWide
try { _buildSamePictureWide = import.meta.env.VITE_PRESS_SAME_PICTURE_WIDE } catch { _buildSamePictureWide = undefined }

function _storedSamePictureWide() {
  try { return globalThis.localStorage?.getItem(PRESS_SAME_PICTURE_WIDE_KEY) ?? null } catch { return null }
}

let _samePictureWide = null
/** The same question of the extended-hours view and of D / W / M (chart/samePicture). Its own switch, under the same kill. */
export function pressSamePictureWideOn() {
  if (chartSpeedKilled()) return false
  if (_samePictureWide === null) _samePictureWide = resolvePressSwitch({ stored: _storedSamePictureWide(), buildConst: _buildSamePictureWide })
  return _samePictureWide
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressSamePictureWideForTests(v) { _samePictureWide = v === null || v === undefined ? null : !!v }

export const PRESS_OWN_DRAW_KEY = 'uct.press.ownDraw'

let _buildOwnDraw
try { _buildOwnDraw = import.meta.env.VITE_PRESS_OWN_DRAW } catch { _buildOwnDraw = undefined }

function _storedOwnDraw() {
  try { return globalThis.localStorage?.getItem(PRESS_OWN_DRAW_KEY) ?? null } catch { return null }
}

let _ownDraw = null
/** Is the long frame that drew a small board's hidden charts for a hovered row left out of the busy-page rule, for the
 *  answer those charts wait for (chart/pressBoard)? Never under the server's kill, as above. */
export function pressOwnDrawOn() {
  if (chartSpeedKilled()) return false
  if (_ownDraw === null) _ownDraw = resolvePressSwitch({ stored: _storedOwnDraw(), buildConst: _buildOwnDraw })
  return _ownDraw
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressOwnDrawForTests(v) { _ownDraw = v === null || v === undefined ? null : !!v }

export const PRESS_LEFT_WORK_KEY = 'uct.press.leftWork'

let _buildLeftWork
try { _buildLeftWork = import.meta.env.VITE_PRESS_LEFT_WORK } catch { _buildLeftWork = undefined }

function _storedLeftWork() {
  try { return globalThis.localStorage?.getItem(PRESS_LEFT_WORK_KEY) ?? null } catch { return null }
}

let _leftWork = null
/** Is background work for tickers the member has left bounded (saves) and ended (loads, reads): lib/leftWork.js? On unless the
 *  browser or the build turned it off; never under the server's kill (chartSpeedKilled). Off: every save, load and read as before. */
export function pressLeftWorkOn() {
  if (chartSpeedKilled()) return false
  if (_leftWork === null) _leftWork = resolvePressSwitchOn({ stored: _storedLeftWork(), buildConst: _buildLeftWork })
  return _leftWork
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressLeftWorkForTests(v) { _leftWork = v === null || v === undefined ? null : !!v }

export const PRESS_ROW_AFTER_KEY = 'uct.press.rowAfter'

function _storedRowAfter() {
  try { return globalThis.localStorage?.getItem(PRESS_ROW_AFTER_KEY) ?? null } catch { return null }
}

let _rowAfter = null
/** Is a clicked list row marked right after the charts' picture, as an arrow key's is (pages/Watchlists onRowSelect)? Yes, unless the
 *  browser turned it off; never under the server's kill, as above. Off: in the picture's own frame, as before. */
export function pressRowAfterOn() {
  if (chartSpeedKilled()) return false
  if (_rowAfter === null) _rowAfter = resolvePressSwitchOn({ stored: _storedRowAfter() })
  return _rowAfter
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressRowAfterForTests(v) { _rowAfter = v === null || v === undefined ? null : !!v }

export const PRESS_HAND_SCALE_KEY = 'uct.press.handScale'

function _storedHandScale() {
  try { return globalThis.localStorage?.getItem(PRESS_HAND_SCALE_KEY) ?? null } catch { return null }
}

let _handScale = null
/** Is the hidden chart shown at a ticker or timeframe press although the member has dragged the price scale by hand, when its own scale
 *  stands as that press leaves it (chart/doubleBuffer `scaleStands`)? Yes, unless the browser turned it off; never under the server's
 *  kill, as above. Off: such a press is the full redraw, as before. */
export function pressHandScaleOn() {
  if (chartSpeedKilled()) return false
  if (_handScale === null) _handScale = resolvePressSwitchOn({ stored: _storedHandScale() })
  return _handScale
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressHandScaleForTests(v) { _handScale = v === null || v === undefined ? null : !!v }

export const PRESS_REPLAY_DAY_KEY = 'uct.press.replayDay'

function _storedReplayDay() {
  try { return globalThis.localStorage?.getItem(PRESS_REPLAY_DAY_KEY) ?? null } catch { return null }
}

let _replayDay = null
/** Is the hidden chart shown at a ticker press while a date replay stands on the chart (not while it plays), when it is cut at the very
 *  candle shown (chart/doubleBuffer `viewBlocked`, `flipDecision`)? Yes, unless the browser turned it off; never under the server's
 *  kill, as above. Off: every press in a replay is the full redraw, as before. */
export function pressReplayDayOn() {
  if (chartSpeedKilled()) return false
  if (_replayDay === null) _replayDay = resolvePressSwitchOn({ stored: _storedReplayDay() })
  return _replayDay
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressReplayDayForTests(v) { _replayDay = v === null || v === undefined ? null : !!v }

export const GRID_AXIS_KEEP_KEY = 'uct.grid.axisKeep'

function _storedGridAxisKeep() {
  try { return globalThis.localStorage?.getItem(GRID_AXIS_KEEP_KEY) ?? null } catch { return null }
}

let _buildGridAxisKeep
try { _buildGridAxisKeep = import.meta.env.VITE_GRID_AXIS_KEEP } catch { _buildGridAxisKeep = undefined }

let _gridAxisKeep = null
/** Does the Multi Chart grid keep one price-axis share for its life (chart/axisFitContext)? Yes, unless the
 *  browser or the build turned it off; never under the server's kill, as above. */
export function gridAxisKeepOn() {
  if (chartSpeedKilled()) return false
  if (_gridAxisKeep === null) _gridAxisKeep = resolvePressSwitchOn({ stored: _storedGridAxisKeep(), buildConst: _buildGridAxisKeep })
  return _gridAxisKeep
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setGridAxisKeepForTests(v) { _gridAxisKeep = v === null || v === undefined ? null : !!v }

export const GRID_AXIS_STILL_KEY = 'uct.grid.axisStill'

function _storedGridAxisStill() {
  try { return globalThis.localStorage?.getItem(GRID_AXIS_STILL_KEY) ?? null } catch { return null }
}

let _gridAxisStill = null
/** Does the Multi Chart grid's price-axis column keep its width while somebody looks (chart/axisFitContext `still`)? Yes, unless the
 *  browser turned it off; never under the server's kill, as above. */
export function gridAxisStillOn() {
  if (chartSpeedKilled()) return false
  if (_gridAxisStill === null) _gridAxisStill = resolvePressSwitchOn({ stored: _storedGridAxisStill() })
  return _gridAxisStill
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setGridAxisStillForTests(v) { _gridAxisStill = v === null || v === undefined ? null : !!v }

export const GRID_TYPED_LAYER_KEY = 'uct.grid.typedLayer'

function _storedGridTypedLayer() {
  try { return globalThis.localStorage?.getItem(GRID_TYPED_LAYER_KEY) ?? null } catch { return null }
}

let _buildGridTypedLayer
try { _buildGridTypedLayer = import.meta.env.VITE_GRID_TYPED_LAYER } catch { _buildGridTypedLayer = undefined }

let _gridTypedLayer = null
/** Does the Multi Chart cell being typed into draw the typed ticker in a hidden chart before Enter (charts/grid/gridTypedLayer)? Yes,
 *  unless the browser or the build turned it off; never under the server's kill, as above. */
export function gridTypedLayerOn() {
  if (chartSpeedKilled()) return false
  if (_gridTypedLayer === null) _gridTypedLayer = resolvePressSwitchOn({ stored: _storedGridTypedLayer(), buildConst: _buildGridTypedLayer })
  return _gridTypedLayer
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setGridTypedLayerForTests(v) { _gridTypedLayer = v === null || v === undefined ? null : !!v }

export const GRID_OWN_FRAME_KEY = 'uct.grid.ownFrame'

function _storedGridOwnFrame() {
  try { return globalThis.localStorage?.getItem(GRID_OWN_FRAME_KEY) ?? null } catch { return null }
}

let _gridOwnFrame = null
/** Does Enter in a Multi Chart cell show the hidden chart that holds the ticker in the press's own task (hooks/useSymbolHandoff
 *  swapInPress)? Yes, unless the browser turned it off; never under the server's kill, as above. */
export function gridOwnFrameOn() {
  if (chartSpeedKilled()) return false
  if (_gridOwnFrame === null) _gridOwnFrame = resolvePressSwitchOn({ stored: _storedGridOwnFrame() })
  return _gridOwnFrame
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setGridOwnFrameForTests(v) { _gridOwnFrame = v === null || v === undefined ? null : !!v }
