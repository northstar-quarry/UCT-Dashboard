// app/src/components/chart/engine/lowerTf.js
//
// ─── ⭐⭐ C27 / C41 — `request.security` / `request.security_lower_tf` AT A TIMEFRAME
//     BELOW THE CHART'S OWN (intraday bars read from a daily or weekly chart) ─────
//
// THE ONE PLACE THE LOWER-TIMEFRAME RULES ARE STATED. `pine.js` asks
// `lowerTfRefusal` whether a request is served (and says why not, by name); the
// reading itself — which intraday bars, bucketed how, mapped onto which chart bar,
// and when a chart bar is UNKNOWN — is `intrabarSeries` / `intrabarGroups` /
// `readLowerTf` below; what one BINDING is handed is `resolveLowerTf`. Nothing
// else restates any of it.
//
// ── WHAT PINE MEANS ───────────────────────────────────────────────────────────
//   (a) `request.security(sym, lowerTf, expr)` on a higher-timeframe chart: `expr`
//       is evaluated on the lower-timeframe bars (their own history, their own
//       recurrences) and each chart bar reads its LAST intrabar's value
//       (lookahead off). The tree node is `ltf` (`parse.js::NODE_TYPES`).
//   (b) `request.security_lower_tf(sym, tf, expr)`: the ARRAY of `expr` over every
//       intrabar inside the chart bar, in time order (`intrabarArrays`).
//
// ── WHAT IS WITNESSED (committed captures) ───────────────────────────────────────
//   * BUCKETING. TradingView's regular-session 60m bars open at 09:30, 10:30, …,
//     15:30 (the last one 30 minutes), NOT on the clock hour, and each is exactly
//     the aggregate of the regular-session 5m / 15m bars inside it
//     (`vw-clock-vwap-spy-5-ext-2026-09-28` against
//     `vw-time-session-spy-60-rth-2026-09-28`; RDDT 15 → 60 on 4,413 buckets,
//     `vw-bar-counters-rddt-{15,60}-2026-09-30`). Its 240m bars open at 09:30 and
//     13:30 (the second 13:30–16:00; a 13:00 half-day has 09:30 only) and are the
//     aggregate of the 60m bars inside (`vw-bar-counters-rddt-240-2026-09-30`).
//     ⛔ OUR STORE'S `tf=60` IS CLOCK-ALIGNED (09:30–10:00, 10:00–11:00, … —
//     `bars_fetch.py::bucket_60_et_unix_seconds`), so a `"60"` or `"240"` read is
//     built here from the store's `tf=15` bars, bucketed from the session open
//     (`LOWER_TF_SOURCE`).
//   * THE CHART'S DAILY BAR IS NOT THE AGGREGATE OF ITS INTRADAY BARS. SPY 1D vs its
//     own regular-session 60m bars, 2,951 sessions 2015–2026: close equal on 190
//     (`vw-bool-cast-spy-1d` / `vw-bool-cast-spy-60`, 2026-09-28). So a
//     lower-timeframe read can never be derived from the daily bars in hand.
//   * THE CHART SESSION. A 1D chart's symbol reports the regular session
//     (`symbol.session` `0930-1600` in every SPY 1D capture).
//   * ⭐ C41 (2026-09-30 evening, `vw-lower-tf-{spy-1d,spy-1w,rddt-1d}`) — THE TWO
//     RULES C27 COULD NOT SERVE ON:
//       (i)  WHICH INTRABAR. `request.security(own, "60", close)` on a 1D chart is
//            the close of the day's LAST regular-session 60m bar (L02: SPY
//            2,951 / 2,951 days against `vw-bool-cast-spy-60`, RDDT 634 / 634
//            against `vw-bar-counters-rddt-60`), its `time` that bar's open (L03),
//            and the child runs on the intraday series (L04: Pine's EMA(9) over
//            the 60m closes, 2,666 / 2,666, max abs diff 4.5e-13). `"15"` (L05),
//            `"5"` (L06) and `"240"` (L15/L16) read the same way.
//       (ii) WHICH SESSION. The REGULAR one: L03 is 15:30 ET (12:30 on a 13:00
//            half-day), L09 is 7 bars (4 on a half-day), never 16; L10 is 09:30.
//     On a 1W chart L02 is the WEEK's last 60m close and L09 the week's 60m bar
//     count (35 in a full week): 612 / 612 complete weeks.
//
// ── WHAT IS STILL REFUSED BY NAME (`LOWER_TF_REFUSAL`) ───────────────────────────
//   * `lower-tf:lookahead` — the capture shows the chart bar's FIRST intrabar
//     (L07/L08) but `na` on RDDT's listing day, and no node carries that pick.
//   * `lower-tf:intrabar-array` — the array's size, first, last and sum are
//     witnessed (L09–L12); an array has no column here. (The per-bar runtime lane holds arrays: it asks
//     `lowerTfListRefusal`, and reads its lists through this file's own series and groups.)
//   * `lower-tf:session` — a `ticker.modify(…, session.*)` / `ticker.new(…,
//     session.*)` symbol. The extended control (L13/L14) did not discriminate on
//     1D and differs unexplained on 1W, so an explicit session is not readable.
//   * `lower-tf:other-symbol`, `lower-tf:intraday-chart`, `lower-tf:not-served`
//     (a code no store timeframe builds), `lower-tf:unwitnessed` (a code or a
//     chart period no capture shows: `1`, `30`, a monthly chart),
//     `lower-tf:screen` (a screen holds daily bars only), `lower-tf:runtime-lane`
//     (the dark per-bar runtime lane reads no intraday bars),
//     `lower-tf:expression` (a child the intraday series cannot answer the way
//     TradingView's does: a bar counter, `barstate.*`, a recurrence, a nested
//     request — its value depends on where the series starts, and ours starts
//     later than TradingView's).
//   * `lower-tf:series-unproven` — with the gate on, a child that reads anything but `close`: of our
//     bars' prices only the closes agree well enough with TradingView's (`lowerTfProven.js`).
//
// ── WHERE THE BARS COME FROM ─────────────────────────────────────────────────────
//   In the product: the chart's OWN ticker at the store timeframe
//   `LOWER_TF_SOURCE[code]` — `GET /api/bars/{ticker}?tf=<source>` through the same
//   secondary-bars cache a `sym:` source uses (`secondaryBars.js::ensureAll`,
//   `useSecondarySources.js::useLowerTfSources`), the depth from
//   `lowerTfFetchPlan` (capped at the route's 60,000). The store's intraday bars
//   include extended hours; `intrabarSeries` keeps only TradingView's regular
//   session for the day (`tradingViewCloseMinute`). In the vendor harness: only
//   from committed captures of the chart's own symbol, regular session.
//   ⚠️ OUR STORE'S INTRADAY BARS ARE NOT TRADINGVIEW'S. The rule is proved on the
//   vendor's bars; a live value is TradingView's only where our store's intraday
//   bars agree with TradingView's for that symbol and day.
//
// ── COVERAGE: A CHART BAR IS KNOWN ONLY WHOLE, NEVER PARTIAL ──────────────────────
//   A chart bar is UNKNOWN (withheld — never `na`: `nz` would turn a gap into 0,
//   `na(x)` into true) unless EVERY one of its sessions is complete in the supply
//   — every bucket from 09:30 to the session close present, each built from every
//   source slot inside it — no intrabar is missing within the expression's reach
//   (`maxLookback`, in intrabars) of the one it reads, and that reach does not run
//   off the FRONT of the supply. A forming session is incomplete, so the newest
//   chart bar of a live chart is unknown by the same rule.
//   ⭐ DEPTH (C41). Where TradingView itself has no intraday history it reads `na`
//   and an array of size 0 (SPY 15m before 2011-06-06, 5m before 2021-08-16, 60m
//   on 1W before 2000). Our store's depth is not TradingView's, and where its
//   history ends is a fact about the vendor's plan, not a rule — so a chart bar
//   before OUR supply is UNKNOWN (withheld), never `na`. Nothing is invented.

import { etClockAt } from '../indicators.js'
import { tradingViewCloseMinute, SESSION_OPEN_MINUTE } from '../../../lib/marketClock/tradingViewSession.js'
import { interpret, isoDay, tfBucket } from './ast/interpret.js'
// ⭐ W5-T2 — the gate through its leaf seam: the flag itself is read at the door (`lowerTfGate.js`)
import { lowerTfServingEnabled, lowerTfCodeUnproven } from './lowerTfServing.js'
import { boundAtInputs } from './knobBind.js'

const EXTENDED_OPEN_MINUTE = 240

/** Why a lower-timeframe request is not served — one code per sentence, so a
 *  rail and a surface can name the reason without matching prose. */
export const LOWER_TF_REFUSAL = Object.freeze({
  UNWITNESSED: 'lower-tf:unwitnessed',
  NOT_SERVED: 'lower-tf:not-served',
  LOOKAHEAD: 'lower-tf:lookahead',
  OTHER_SYMBOL: 'lower-tf:other-symbol',
  OTHER_SYMBOLS: 'lower-tf:other-symbols',
  INTRADAY_CHART: 'lower-tf:intraday-chart',
  INTRABAR_ARRAY: 'lower-tf:intrabar-array',
  SESSION: 'lower-tf:session',
  EXPRESSION: 'lower-tf:expression',
  SCREEN: 'lower-tf:screen',
  RUNTIME_LANE: 'lower-tf:runtime-lane',
  // ⭐ the rule is witnessed and the DATA is not (`lowerTfGate.js`): every read
  // that would otherwise be served is refused under this name while the gate is off.
  STORE_UNMEASURED: 'lower-tf:store-unmeasured',
  // ⭐ e98 (owner ruling 2026-11-26) — a child reading `volume` once the gate is on: a definition difference
  // (`LOWER_TF_VOLUME_DEFINITION`), withheld by name, never served
  VOLUME_DEFINITION: 'lower-tf:volume-definition',
  // ⭐ "closes only" (`lowerTfProven.js`) — a child reading anything but `close` once the gate is on
  SERIES_UNPROVEN: 'lower-tf:series-unproven',
  // decided per BINDING (`resolveLowerTf`), never at the translate door:
  FRAMED: 'lower-tf:framed',
  NO_BARS: 'lower-tf:no-bars',
  // the list form (`request.security_lower_tf`, `lowerTfListRefusal`):
  ABOVE_CHART: 'lower-tf:above-chart',
  LIST_ARGUMENT: 'lower-tf:list-argument',
})

/** ⭐ e98 (owner ruling 2026-11-26) — WHY OUR INTRADAY VOLUME IS NOT TRADINGVIEW'S: the one sentence, read by the
 *  translator's refusal (`pine.js::lowerTfChildRefusal`) and the store witness's known definition differences. */
export const LOWER_TF_VOLUME_DEFINITION = "our volume includes odd lots; TradingView's excludes them"

/** ⭐ THE CAPTURE EACH RULE RESTS ON, or null where none does. A lower-timeframe
 *  read is served only when EVERY row names one (`lowerTfWitnessed`). */
export const LOWER_TF_WITNESS = Object.freeze({
  bucketing: 'vw-clock-vwap-spy-5-ext-2026-09-28 + vw-time-session-spy-60-rth-2026-09-28',
  chartBarIsNotIntrabarAggregate: 'vw-bool-cast-spy-1d-2026-09-28 + vw-bool-cast-spy-60-2026-09-28',
  chartSession: 'vw-time-session-spy-1d-2026-09-28 (symbol.session 0930-1600)',
  requestValue: 'vw-lower-tf-spy-1d-2026-09-30 + vw-lower-tf-rddt-1d-2026-09-30 (L02/L03 the LAST '
    + 'regular-session intrabar, L04 the child on the intraday series; against '
    + 'vw-bool-cast-spy-60-2026-09-28 and vw-bar-counters-rddt-60-2026-09-30)',
  requestSession: 'vw-lower-tf-spy-1d-2026-09-30 + vw-lower-tf-rddt-1d-2026-09-30 (L03 15:30 ET, '
    + 'L09 7 bars / 4 on a half-day, L10 09:30 — the regular session)',
})

/** ⭐ C41 — THE CAPTURE ROW THAT SHOWS EACH CODE READ BELOW A CHART, or null. A
 *  code the store could build but no capture shows is `lower-tf:unwitnessed`. */
export const LOWER_TF_CODE_WITNESS = Object.freeze({
  // ⭐ (feat/lower-tf-1-30) vw-lower-tf-1-30-spy-1d-2026-10-02 M04/M05: the day's last RTH 1m bar, on every day the
  // 1m capture holds (vw-bar-counters-spy-1-2026-10-02); railed in vendorHarness.lowerTf130.test.js
  1: 'vw-lower-tf-1-30-spy-1d-2026-10-02 M04 (vw-bar-counters-spy-1-2026-10-02)',
  5: 'vw-lower-tf-rddt-1d-2026-09-30 L06 (vw-bar-counters-rddt-5-2026-09-30)',
  15: 'vw-lower-tf-rddt-1d-2026-09-30 L05 (vw-bar-counters-rddt-15-2026-09-30)',
  // ⭐ (feat/lower-tf-1-30) the same capture's M02/M03: the day's last RTH 30m bar (15:30 ET) on every day the 30m
  // capture holds (vw-bar-counters-spy-30-2026-10-02)
  30: 'vw-lower-tf-1-30-spy-1d-2026-10-02 M02 (vw-bar-counters-spy-30-2026-10-02)',
  60: 'vw-lower-tf-spy-1d-2026-09-30 L02 (vw-bool-cast-spy-60-2026-09-28)',
  240: 'vw-lower-tf-rddt-1d-2026-09-30 L15/L16 (vw-bar-counters-rddt-240-2026-09-30)',
})

/** ⭐ C41 — THE CAPTURE THAT SHOWS A LOWER READ ON EACH CHART PERIOD, or null.
 *  A monthly chart has none: its reads stay unknown, by name. */
export const LOWER_TF_CHART_WITNESS = Object.freeze({
  D: 'vw-lower-tf-spy-1d-2026-09-30 + vw-lower-tf-rddt-1d-2026-09-30',
  W: 'vw-lower-tf-spy-1w-2026-09-30 (L02 the week\'s last 60m close, L09 35 bars)',
  M: null,
})

/** ⭐⭐ THE LIST FORM: which capture shows `request.security_lower_tf` at each timeframe, per chart. A chart or a
 *  timeframe with no row here is `lower-tf:unwitnessed`, whatever the plain read above has. */
const LIST_398 = 'hist-check-398-rddt-1d-2026-12-24'
export const LOWER_TF_LIST_WITNESS = Object.freeze({
  // (and any other whole number of minutes on a daily chart: `LOWER_TF_ANY_CODE_WITNESS`)
  D: Object.freeze({ 5: LIST_398, 15: LIST_398, 60: 'hist-check-407-rddt-1d-2026-12-24' }),
  60: Object.freeze({ 5: 'hist-check-398-rddt-60-2026-12-24', 15: 'hist-check-398-rddt-60-2026-12-24' }),
})

/** The capture that would settle a row still unwitnessed. */
export const LOWER_TF_SETTLING_CAPTURE =
  'probe `tools/visual_conformance/probes/vw-lower-tf.pine` (Q-L1 in '
  + '`docs/pine/capture-queue-2026-09-30-lower-tf.md`) with a row at this timeframe, on this '
  + 'chart period, beside TradingView\'s own intraday bars of the symbol at that timeframe'

/** Is every rule a served read needs witnessed? */
export function lowerTfWitnessed(witness = LOWER_TF_WITNESS) {
  return Object.values(witness).every((w) => typeof w === 'string' && w.length > 0)
}

/** ⭐⭐ THE REQUESTED CODE → THE STORE TIMEFRAME ITS BARS ARE BUILT FROM. Only codes
 *  the store can build (`GET /api/bars?tf=1/5/15/30/60`). `60` and `240` are
 *  built from `15`: the store's own 60m bars are clock-aligned and TradingView's
 *  open at 09:30 + 60k / 240k (witnessed, `LOWER_TF_WITNESS.bucketing` and
 *  `LOWER_TF_CODE_WITNESS[240]`). `1/5/15/30` are aligned on the 09:30 grid in
 *  both. Every other code is not served. */
export const LOWER_TF_SOURCE = Object.freeze({ 1: '1', 5: '5', 15: '15', 30: '15', 60: '15', 240: '15' })
/** ⭐⭐ ENGINE 153 — ANY WHOLE NUMBER OF MINUTES UP TO A DAY (`hist-check-568`, `-569`, NYSE:RDDT 1D: 1, 2, 3, 4, 10, 20, 24, 30, 45, 90, 120,
 *  180, 240, 360, 390, 540, 720 and 1440): cut from 09:30 in steps of that length, the last one ending at the session's close, and a
 *  length of 390 or more is the whole session. Built from the longest of 15, 5 and 1 minute that divides it. Null: not such a code. */
export const LOWER_TF_ANY_CODE_WITNESS = 'hist-check-568-rddt-1d-2026-12-24 + hist-check-569-rddt-1d-2026-12-24'
export function lowerTfSourceOf(code) {
  const c = String(code)
  if (Object.prototype.hasOwnProperty.call(LOWER_TF_SOURCE, c)) return LOWER_TF_SOURCE[c]
  const n = /^[1-9][0-9]{0,3}$/.test(c) ? Number(c) : 0
  return n >= 1 && n <= 1440 ? ['15', '5', '1'].find((s) => n % Number(s) === 0) : null
}

const minutesOf = (code) => (typeof code === 'string' && /^[0-9]+$/.test(code) ? Number(code) : null)
const CHART_PERIODS = new Set(['D', 'W', 'M'])
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

/** Is `code` a lower-timeframe request on a chart at `base`? A minute code on a
 *  D/W/M chart — the question the door asks before it asks anything else. */
export function isLowerTfRequest(code, base) {
  return minutesOf(String(code)) !== null && (CHART_PERIODS.has(String(base)) || minutesOf(String(base)) !== null)
    && (minutesOf(String(base)) === null || minutesOf(String(code)) < minutesOf(String(base)))
}

/** ⭐⭐ WHY A LOWER-TIMEFRAME REQUEST IS NOT SERVED, or null when it is.
 *  `{code, why}` — `code` from `LOWER_TF_REFUSAL`, `why` the member's sentence.
 *  Checked in this order: the shape (array form, an explicit session, another
 *  symbol, look-ahead, the screen lane, an intraday chart, a code the store does
 *  not build), then the witnesses (the two rules, the code's own row, the chart period's). */
export function lowerTfRefusal({ code, base, lookahead = false, other = null, array = false, session = null,
  screen = false } = {}, witness = LOWER_TF_WITNESS) {
  const c = String(code)
  const shown = `\`${c}\``
  if (array) {
    return { code: LOWER_TF_REFUSAL.INTRABAR_ARRAY,
      why: `${LOWER_TF_REFUSAL.INTRABAR_ARRAY}: an intrabar ARRAY (one value per ${shown} bar inside `
        + 'each chart bar) has no column here. TradingView\'s array is the regular session\'s '
        + 'intrabars in time order (its size, first, last and sum are captured, '
        + '`vw-lower-tf-spy-1d-2026-09-30` L09–L12); a plain `request.security` at that timeframe '
        + 'reads the last of them and is served' }
  }
  if (session) {
    return { code: LOWER_TF_REFUSAL.SESSION,
      why: `${LOWER_TF_REFUSAL.SESSION}: \`${session}\` names a session for a read at ${shown}, below `
        + 'this chart\'s timeframe — the captured control (`vw-lower-tf` L13/L14, '
        + '`ticker.modify(…, session.extended)`) read the regular session\'s values on a 1D chart '
        + 'and an unexplained bar count on 1W, so which intrabars an explicit session reads is not '
        + 'settled. `syminfo.tickerid` reads the regular session and is served' }
  }
  if (other) {
    return { code: LOWER_TF_REFUSAL.OTHER_SYMBOL,
      why: `${LOWER_TF_REFUSAL.OTHER_SYMBOL}: \`${other}\` at ${shown}, below this chart's timeframe — `
        + 'another symbol\'s intraday bars are not read' }
  }
  if (lookahead) {
    return { code: LOWER_TF_REFUSAL.LOOKAHEAD,
      why: `${LOWER_TF_REFUSAL.LOOKAHEAD}: look-ahead on (or a \`lookahead\` spelling this door cannot `
        + `read) at ${shown}, below this chart's timeframe — TradingView answers the chart bar's `
        + 'FIRST intrabar then (`vw-lower-tf-spy-1d-2026-09-30` L07/L08) and `na` on a listing day '
        + '(`vw-lower-tf-rddt-1d-2026-09-30`), a reading this engine has no node for' }
  }
  if (screen) {
    return { code: LOWER_TF_REFUSAL.SCREEN,
      why: `${LOWER_TF_REFUSAL.SCREEN}: ${shown} is below the daily bars a screen evaluates — a screen `
        + 'holds no intraday bars, so this read is served on a chart only' }
  }
  if (minutesOf(String(base)) !== null) {
    return { code: LOWER_TF_REFUSAL.INTRADAY_CHART,
      why: `${LOWER_TF_REFUSAL.INTRADAY_CHART}: ${shown} inside an intraday chart bar is not read` }
  }
  if (!lowerTfSourceOf(c)) {
    return { code: LOWER_TF_REFUSAL.NOT_SERVED,
      why: `${LOWER_TF_REFUSAL.NOT_SERVED}: ${shown} is not a whole number of minutes up to a day, which is what the bar store builds` }
  }
  if (!lowerTfWitnessed(witness) || !(LOWER_TF_CODE_WITNESS[c] || String(base) === 'D')
      || (own(LOWER_TF_CHART_WITNESS, String(base)) && !LOWER_TF_CHART_WITNESS[String(base)])) {
    return { code: LOWER_TF_REFUSAL.UNWITNESSED,
      why: `${LOWER_TF_REFUSAL.UNWITNESSED}: ${shown} below a ${String(base)} chart reads intraday bars, `
        + 'and no committed capture shows TradingView answering that timeframe on that chart '
        + `period — ${LOWER_TF_SETTLING_CAPTURE}` }
  }
  // ⭐⭐ THE LAST QUESTION, AND THE ONLY ONE ABOUT DATA. Everything above is a rule
  // a capture settles; this one is whether OUR intraday bars are TradingView's.
  // Asked last, so every other refusal keeps its own name whatever the gate says.
  if (!lowerTfServingEnabled()) {
    return { code: LOWER_TF_REFUSAL.STORE_UNMEASURED,
      why: `${LOWER_TF_REFUSAL.STORE_UNMEASURED}: ${shown} is below this chart's timeframe, so it reads `
        + 'intraday bars — and our intraday bars have not been measured against TradingView\'s. '
        + 'TradingView\'s answer is known (the day\'s last regular-session bar, '
        + '`vw-lower-tf-spy-1d-2026-09-30`); it is not served until a stored '
        + '`/api/bars/<ticker>?tf=15` payload has been compared with TradingView\'s 15-minute '
        + 'bars for the same sessions (`storeIntradayAgreement`)' }
  }
  // ⭐⭐ "closes only" — the gate is on, and OUR bars at this timeframe are still not good enough (`lowerTfCodeUnproven`)
  const unproven = lowerTfCodeUnproven(c)
  if (unproven) {
    return { code: LOWER_TF_REFUSAL.STORE_UNMEASURED,
      why: `${LOWER_TF_REFUSAL.STORE_UNMEASURED}: ${shown} is below this chart's timeframe, so it reads our `
        + `intraday bars at that timeframe, and ${unproven}` }
  }
  return null
}

/** A timeframe's length in minutes, for telling below from above: a week is 7 days, a month 30. Null where it is none. */
const spanOf = (code) => {
  const m = /^([1-9][0-9]*)?([SDWM])?$/.exec(String(code))
  if (!m || (!m[1] && !m[2])) return null
  return Number(m[1] || 1) * (m[2] ? { S: 1 / 60, D: 1440, W: 10080, M: 43200 }[m[2]] : 1)
}

/** ⭐⭐ Where the timeframe of a list stands beside the chart's: `'own'`, `'above'`, `'below'`, or null (neither is known). */
export function lowerTfListPlace(code, base) {
  const a = spanOf(code)
  const b = spanOf(base)
  // (⭐ `"1440"` on a daily chart is the whole session's intraday bar, not the day: its close is the last trade's, not the auction's,
  // on 600 of 694 days of `hist-check-569` A45)
  if (a !== null && a === b && minutesOf(String(code)) !== null && minutesOf(String(base)) === null) return 'below'
  return a === null || b === null ? null : a === b ? 'own' : a > b ? 'above' : 'below'
}

/** ⭐⭐ WHY A LIST OF INTRADAY BARS (`request.security_lower_tf`) IS NOT SERVED, or null when it is: `{code, why}`, as
 *  `lowerTfRefusal`. The RULES were read on NYSE:RDDT (`hist-check-407` by day, `hist-check-398` by day and by hour):
 *    · below the chart: one item per intraday bar inside the chart bar, oldest first (`intrabarGroups`);
 *    · the chart's own timeframe: one item, the chart bar's own value (407 `f1`, `f2`);
 *    · above the chart: `na` where `ignore_invalid_timeframe = true` is written (407 `f3`); without it TradingView
 *      stops the script, so it is refused here.
 *  ⛔ The same gate, asked last, and then the same question about OUR bars, as the plain read. */
export function lowerTfListRefusal({ code, base, other = null, session = null, ignoreInvalid = false } = {}) {
  const c = String(code)
  const shown = `\`${c}\``
  const place = lowerTfListPlace(c, base)
  if (session || other) return lowerTfRefusal({ code: c, base, session, other })
  if (place === null || (place === 'own' && c !== String(base))) {
    return { code: LOWER_TF_REFUSAL.NOT_SERVED,
      why: `${LOWER_TF_REFUSAL.NOT_SERVED}: ${shown} is not a timeframe this list can be read at` }
  }
  if (place === 'above' && !ignoreInvalid) {
    return { code: LOWER_TF_REFUSAL.ABOVE_CHART,
      why: `${LOWER_TF_REFUSAL.ABOVE_CHART}: ${shown} is above this chart's timeframe, and \`request.security_lower_tf\` `
        + 'reads the bars inside one chart bar. TradingView stops the script there too, unless '
        + '`ignore_invalid_timeframe = true` is written' }
  }
  if (place === 'below' && !lowerTfSourceOf(c)) return lowerTfRefusal({ code: c, base: 'D' })
  const row = LOWER_TF_LIST_WITNESS[String(base)]
  if (place === 'below' && !(row && row[c]) && String(base) !== 'D') {
    return { code: LOWER_TF_REFUSAL.UNWITNESSED,
      why: `${LOWER_TF_REFUSAL.UNWITNESSED}: a list of ${shown} bars on a \`${String(base)}\` chart has not been read on `
        + 'TradingView. What has: any whole number of minutes on a daily chart, 5 and 15 on an hourly one' }
  }
  if (!lowerTfServingEnabled()) {
    return { code: LOWER_TF_REFUSAL.STORE_UNMEASURED,
      why: `${LOWER_TF_REFUSAL.STORE_UNMEASURED}: a list of ${shown} bars is not switched on in this build` }
  }
  const unproven = place === 'below' ? lowerTfCodeUnproven(c) : null
  return unproven ? { code: LOWER_TF_REFUSAL.STORE_UNMEASURED,
    why: `${LOWER_TF_REFUSAL.STORE_UNMEASURED}: ${shown} is below this chart's timeframe, so it reads our `
      + `intraday bars at that timeframe, and ${unproven}` } : null
}

const ymdOf = (p) => p.y * 10000 + p.m * 100 + p.d
const isoOfYmd = (ymd) => `${String(Math.floor(ymd / 10000)).padStart(4, '0')}-`
  + `${String(Math.floor(ymd / 100) % 100).padStart(2, '0')}-${String(ymd % 100).padStart(2, '0')}`

function ymdAddDays(ymd, k) {
  const y = Math.floor(ymd / 10000); const m = Math.floor(ymd / 100) % 100; const d = ymd % 100
  const u = new Date(Date.UTC(y, m - 1, d + k))
  return u.getUTCFullYear() * 10000 + (u.getUTCMonth() + 1) * 100 + u.getUTCDate()
}

/** ⭐⭐ THE LOWER-TIMEFRAME SERIES TradingView READS, built from store bars.
 *
 *  `storeBars` are the store's intraday bars at `sourceCode` (unix-second `t`,
 *  extended hours included). Kept: a bar whose New York start minute lies in
 *  TradingView's regular session for its day, [09:30, close) with close from
 *  `tradingViewCloseMinute`. Bucketed from 09:30 in `code` minutes, the last
 *  bucket cut at the close.
 *
 *  ⭐⭐⭐ ENGINE 155 — EVERY BAR WE HOLD IS A BAR, AND NOTHING ELSE IS. A minute in which nothing traded has no bar on TradingView either
 *  (`hist-check-647`: NYSE:RDDT has 384 one-minute bars on 2025-12-16, 389 the day after, of 390), so a missing one is not a gap, and a
 *  longer bar is made of the ones there are. (Before, one missing minute made its day unknown and refused the script.)
 *
 *  @returns {{bars, closes, sessions: Map<ymd,{from, to, close}>, first, last, fromListing, step}}
 *    `bars` in time order, `{t,o,h,l,c,v,day}`; `first` / `last` the first and the newest day held (yyyymmdd, null: none).
 *
 *  ⭐⭐ `listedOn` (yyyymmdd, or absent) — THE SYMBOL'S FIRST TRADING DAY, where the caller knows it: a supply whose first day it is holds
 *  the whole history (`fromListing`). Trading may begin late that day (NYSE:RDDT, 2024-03-21: 4 bars of 60 minutes, `hist-check-407` d1). */
export function intrabarSeries(storeBars, code, sourceCode = lowerTfSourceOf(code), listedOn = null, extended = false) {
  // ⭐⭐ ENGINE 155 — THE EXTENDED SESSION (`hist-check-659`, `-660`, NYSE:RDDT 1D): bars counted from 04:00 to 20:00 (17:00 on a short day)
  const open = extended ? EXTENDED_OPEN_MINUTE : SESSION_OPEN_MINUTE
  const codeMin = minutesOf(String(code))
  const srcMin = minutesOf(String(sourceCode))
  if (!codeMin || !srcMin || codeMin % srcMin !== 0) {
    throw new Error(`intrabarSeries: '${code}' cannot be built from '${sourceCode}'`)
  }
  const days = new Map() // ymd -> {close, buckets: Map<k, {m, b}[]>}
  for (const b of Array.isArray(storeBars) ? storeBars : []) {
    if (!b || typeof b.t !== 'number') continue
    const p = etClockAt(b.t)
    if (!p) continue
    const ymd = ymdOf(p)
    const close = tradingViewCloseMinute(ymd)
    const m = p.h * 60 + p.min
    if (close === null || m < open || m >= (extended ? close + 240 : close)) continue
    let day = days.get(ymd)
    if (!day) { day = { close, buckets: new Map() }; days.set(ymd, day) }
    const k = Math.floor((m - open) / codeMin)
    const bk = day.buckets.get(k)
    if (!bk) day.buckets.set(k, [{ m, b }])
    else if (!bk.some((r) => r.m === m)) bk.push({ m, b }) // a duplicate slot is the same bar
  }
  const bars = []
  const closes = []   // when each of `bars` ends: its length on, or the session's close
  const ends = []     // (extended: the minute of the day each ends)
  const sessions = new Map()
  let ymds = [...days.keys()].sort((a, b) => a - b)
  // ⛔ the supply may begin inside a longer bar: that one's open and volume would be those of a part of it, so the bars start with the next
  if (ymds.length && ymds[0] !== listedOn) {
    const { buckets } = days.get(ymds[0])
    const k = Math.min(...buckets.keys())
    if (Math.min(...buckets.get(k).map((r) => r.m)) - open - k * codeMin >= srcMin) buckets.delete(k)
    if (!buckets.size) ymds = ymds.slice(1)
  }
  for (const ymd of ymds) {
    const { close, buckets } = days.get(ymd)
    const from = bars.length
    for (const k of [...buckets.keys()].sort((a, b) => a - b)) {
      const start = open + k * codeMin
      const end = Math.min(start + codeMin, extended ? close + 240 : close)
      const rows = buckets.get(k).sort((x, y) => x.m - y.m)
      const first = rows[0]
      let h = -Infinity; let l = Infinity; let v = 0
      for (const r of rows) {
        if (r.b.h > h) h = r.b.h
        if (r.b.l < l) l = r.b.l
        v += Number.isFinite(r.b.v) ? r.b.v : 0
      }
      bars.push({ t: first.b.t - (first.m - start) * 60, o: first.b.o, h, l,
        c: rows[rows.length - 1].b.c, v, day: ymd })
      closes.push(first.b.t + (end - first.m) * 60)
      if (extended) ends.push(end)
    }
    sessions.set(ymd, { from, to: bars.length, close })
  }
  const first = ymds.length ? ymds[0] : null
  return { bars, closes, sessions, first, last: ymds.length ? ymds[ymds.length - 1] : null,
    fromListing: first !== null && first === listedOn, step: codeMin, ...(extended ? { ends } : {}) }
}

/** The chart-period key a day belongs to on a `chartTf` chart. */
function periodKey(iso, chartTf) {
  return chartTf === 'D' ? iso : tfBucket(iso, chartTf)
}

/** Every TradingView session in the chart period that holds `iso`. */
function sessionsOfPeriod(iso, chartTf) {
  const [y, m, d] = iso.split('-').map(Number)
  const ymd = y * 10000 + m * 100 + d
  if (chartTf === 'D') return tradingViewCloseMinute(ymd) === null ? [] : [ymd]
  const key = periodKey(iso, chartTf)
  const span = chartTf === 'W' ? 6 : 31
  const out = []
  for (let k = -span; k <= span; k++) {
    const day = ymdAddDays(ymd, k)
    if (periodKey(isoOfYmd(day), chartTf) !== key) continue
    if (tradingViewCloseMinute(day) !== null) out.push(day)
  }
  return out
}

/** The intrabars of a D / W / M chart bar, or null where every session of its period comes after the newest one held. */
function insidePeriod(bar, tf, series) {
  const iso = isoDay(bar && bar.t)
  const days = iso ? sessionsOfPeriod(iso, tf) : []
  if (!days.length || !(days[0] <= series.last)) return null
  const idx = []
  for (const d of days) {
    const s = series.sessions.get(d)
    // (extended: the ones that END inside the regular session, the hour from 09:00 among them and the one from 16:00 not: `hist-check-660`)
    for (let j = s ? s.from : 0; s && j < s.to; j++) if (!series.ends || (series.ends[j] > SESSION_OPEN_MINUTE && series.ends[j] <= s.close)) idx.push(j)
  }
  return idx
}

/** The intrabars of one bar of a `chartMin`-minute chart, or null where it opened after the newest one held. */
function insideMinuteBar(bar, chartMin, series) {
  const p = bar && typeof bar.t === 'number' ? etClockAt(bar.t) : null
  const m = p ? p.h * 60 + p.min : 0
  if (!p || m < SESSION_OPEN_MINUTE || (m - SESSION_OPEN_MINUTE) % chartMin !== 0) return null
  if (!series.bars.length || bar.t > series.bars[series.bars.length - 1].t) return null
  const s = series.sessions.get(ymdOf(p))
  const idx = []
  for (let j = s ? s.from : 0; s && j < s.to; j++) if (series.bars[j].t >= bar.t && series.bars[j].t < bar.t + chartMin * 60) idx.push(j)
  return idx
}

/** ⭐⭐ WHICH INTRABARS SIT INSIDE EACH CHART BAR: `groups[i]` is the ordered list of `series.bars` indices inside chart bar i.
 *
 *  ⭐⭐⭐ ENGINE 155 — AS TRADINGVIEW ANSWERS WHERE ITS OWN INTRADAY HISTORY BEGINS (`hist-check-647-rddt-1d-2026-12-25`, NYSE:RDDT 1D: its
 *  one-minute bars start on day 435 of 694, in the middle of that day): a chart bar before the first one held has NONE, an empty list and
 *  `na` for a single value; the first day has the ones there are; and the script runs from the chart's first bar all the same, its totals
 *  growing from the day there is something to add. What an average reads there starts with the first bar held, as it does there.
 *  null is a chart bar that is NOT YET KNOWN, never one with nothing in it: it comes after the newest intraday bar in hand.
 *
 *  ⭐⭐ ON AN INTRADAY CHART (`list`, the list form alone: `hist-check-398-rddt-60-2026-12-24`) a chart bar holds the intraday
 *  bars from its own open to the next one's, or to the session's close: 4 of "15" and 12 of "5" inside an hour, 2 and
 *  6 inside the 15:30 bar. */
export function intrabarGroups(chartBars, series, chartTf, list = false) {
  const n = Array.isArray(chartBars) ? chartBars.length : 0
  const tf = String(chartTf)
  const chartMin = list ? minutesOf(tf) : null
  if (!CHART_PERIODS.has(tf) && !chartMin) throw new Error(`intrabarGroups: a '${tf}' chart is not a D/W/M chart`)
  return Array.from({ length: n }, (_, i) => (chartMin ? insideMinuteBar(chartBars[i], chartMin, series) : insidePeriod(chartBars[i], tf, series)))
}

/** ⭐ (b) `request.security_lower_tf` — the intrabar values of each chart bar, in
 *  time order, or null where the chart bar is unknown. */
export function intrabarArrays(groups, column) {
  return groups.map((g) => (g ? g.map((j) => column[j]) : null))
}

/** ⭐⭐ ENGINE 153 — WHICH INTRABAR ONE VALUE IS READ FROM (`request.security` below the chart), per chart bar; -1: `na`. The last one inside
 *  the chart bar, whatever the expression (`hist-check-567` A1-A5, A10: 694 of 694 bars), `gaps_on` too (A12). With look-ahead on, the
 *  newest one that had opened when the chart bar did (A6-A9, `hist-check-570` A1): the first inside it, or the day before's last where
 *  trading began late, so `na` on a listing day that opened at 13:00. */
export function intrabarPicks(groups, bars, first) {
  return Int32Array.from(groups, (g) => {
    if (!g || !g.length) return -1
    if (!first) return g[g.length - 1]
    const p = etClockAt(bars[g[0]].t)
    return p && p.h * 60 + p.min <= SESSION_OPEN_MINUTE ? g[0] : g[0] - 1
  })
}

/** ⭐⭐ (a)+(b) READ A LOWER TIMEFRAME: `tree` evaluated on the intraday series
 *  (its own scope, the lower code as its base) and mapped onto the chart bars.
 *  @returns {{column: Float64Array, unknown: Float64Array, arrays: Array,
 *    series}} `column[i]` — the LAST intrabar's value (NaN where unknown);
 *    `unknown[i]` — 1 where chart bar i is unknown; `arrays[i]` — every
 *    intrabar's value, in order (null where unknown). */
export function readLowerTf({ tree, code, chartTf, chartBars, storeBars, sourceCode,
  inputs, budget, scalars, opts } = {}) {
  const series = intrabarSeries(storeBars, code, sourceCode)
  const raw = interpret(tree, series.bars, inputs, budget, scalars,
    { ...(opts || {}), tf: String(code), historyFromListing: undefined, probeBase: undefined })
  const child = Float64Array.from({ length: series.bars.length },
    (_, j) => (raw && typeof raw === 'object' && raw.length !== undefined ? raw[j] : raw))
  const groups = intrabarGroups(chartBars, series, chartTf)
  const n = groups.length
  const column = new Float64Array(n).fill(NaN)
  const unknown = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const g = groups[i]
    if (!g) { unknown[i] = 1; continue }
    if (g.length) column[i] = child[g[g.length - 1]]
  }
  return { column, unknown, arrays: intrabarArrays(groups, child), series }
}

/** ⭐ WHAT THE PRODUCT FETCHES: the store timeframe and how many of its bars
 *  cover `chartBars` regular sessions plus the expression's reach (`reach`
 *  intrabars), capped at the route's limit (`/api/bars` `bars <= 60000`) — a
 *  chart bar beyond the capped depth is simply not covered, hence unknown. */
export const BARS_ROUTE_MAX = 60000
export function lowerTfFetchPlan(code, chartBars, reach = 0) {
  const source = lowerTfSourceOf(code)
  if (!source) return null
  const perSession = Math.ceil((16 * 60 - SESSION_OPEN_MINUTE) / Number(source))
  const perBucket = Number(code) / Number(source)
  // the store's bars include extended hours (04:00–20:00, 16 h): count those too
  const extFactor = (20 * 60 - 4 * 60) / (16 * 60 - SESSION_OPEN_MINUTE)
  const want = Math.ceil(((Math.max(0, chartBars) + 1) * perSession + Math.max(0, reach) * perBucket) * extFactor)
  return { tf: source, bars: Math.min(want, BARS_ROUTE_MAX), capped: want > BARS_ROUTE_MAX }
}

// ─── ⭐⭐ C41 — WHAT ONE BINDING IS HANDED ────────────────────────────────────────
//
// The member door stamps `meta.lowerTf` (the codes a document's `ltf` nodes read —
// `pine.js::LOWER_TF_SINK`). A chart fetches one window per STORE timeframe those
// codes are built from (`lowerTfWindowsOf`), and the bind decides, per code,
// whether this chart's bars may be read (`resolveLowerTf`). `interpret` is handed
// the result as `opts.lowerTf[code] = {bars, groups}` and reads nothing else: an
// unsupplied code is UNKNOWN on every bar.

/** The codes a document's `ltf` nodes read, from the member door's stamp. */
export function lowerTfCodesOf(def) {
  const stamped = def && def.meta && Array.isArray(def.meta.lowerTf) ? def.meta.lowerTf : []
  return [...new Set(stamped.map((c) => String(c)).filter((c) => lowerTfSourceOf(c)))]
    .sort((a, b) => Number(a) - Number(b))
}

/** ⭐⭐ ENGINE 155 — …and those THIS INSTANCE's settings name, where the document says a setting may (`meta.lowerTfBySetting`): a run is
 *  built again for the member's values, so a timeframe picked there is a request of its own. Every text setting that is a whole number
 *  of minutes counts; at worst one window too many is fetched. */
export function lowerTfCodesFor(def, inputs) {
  const codes = lowerTfCodesOf(def)
  if (!def || !def.meta || def.meta.lowerTfBySetting !== true) return codes
  const picked = Object.values(inputs && typeof inputs === 'object' ? inputs : {})
    .filter((v) => typeof v === 'string' && /^[1-9][0-9]{0,3}$/.test(v.trim()) && lowerTfSourceOf(v.trim())).map((v) => v.trim())
  return [...new Set([...codes, ...picked])].sort((a, b) => Number(a) - Number(b))
}

/** How many CHART bars a chart on `chartTf` spans in sessions. */
const sessionsPerChartBar = (chartTf) => (chartTf === 'W' ? 5 : 1)

/** ⭐ THE WINDOWS A CHART FETCHES for a document: one `{tf, bars}` per store
 *  timeframe its codes are built from — the deepest plan any of them asks for,
 *  never above `BARS_ROUTE_MAX`. EMPTY for a document that reads no lower
 *  timeframe, and for a chart period no capture shows a lower read on (an
 *  intraday or monthly chart): nothing is fetched that the bind would refuse.
 *  The reach is a fixed allowance (`LOWER_TF_REACH_ALLOWANCE` intrabars): the
 *  plan is a fetch depth, and a deeper expression is simply unknown further back. */
export const LOWER_TF_REACH_ALLOWANCE = 500
/** ⭐⭐ ENGINE 155 — ANOTHER SYMBOL'S INTRADAY BARS: which a document reads, `"SPY@60"` each (`meta.lowerTfOther`, `memberPaneDefinition.js::
 *  lowerTfOfRun`), and the ones a setting of this instance names instead of the author's timeframe. The rules are the chart symbol's own
 *  (`hist-check-657`, `-658`: AMEX:SPY's hours and four hours on NYSE:RDDT 1D, 694 days). The bar-by-bar run alone reads them. */
export function lowerTfOthersFor(def, inputs = null) {
  const said = def && def.meta && Array.isArray(def.meta.lowerTfOther) ? def.meta.lowerTfOther.map(String) : []
  if (!said.length || def.meta.lowerTfBySetting !== true) return said
  const picked = lowerTfCodesFor({ meta: { lowerTfBySetting: true } }, inputs)
  return [...new Set([...said, ...said.map((s) => s.slice(0, s.indexOf('@'))).flatMap((t) => picked.map((c) => `${t}@${c}`))])]
}
/** The most other symbols one script reads intraday bars of: each is as many bars as the chart symbol's own. */
export const LOWER_TF_OTHERS_MAX = 12

export function lowerTfWindowsOf(def, chartTf, chartBarCount, inputs = null) {
  const tf = String(chartTf)
  // ⛔ nothing is fetched for a read the gate does not serve (`lowerTfGate.js`)
  if (!lowerTfServingEnabled()) return []
  if (!own(LOWER_TF_CHART_WITNESS, tf) || !LOWER_TF_CHART_WITNESS[tf]) return []
  const best = new Map()
  for (const read of [...lowerTfCodesFor(def, inputs), ...(tf === 'D' ? lowerTfOthersFor(def, inputs) : [])]) {
    const at = read.lastIndexOf('@')
    const code = read.slice(at + 1)
    if (lowerTfCodeUnproven(code)) continue
    const plan = lowerTfFetchPlan(code, Math.max(0, chartBarCount || 0) * sessionsPerChartBar(tf),
      LOWER_TF_REACH_ALLOWANCE)
    if (!plan) continue
    const key = read.slice(0, at + 1) + plan.tf
    if (!best.has(key) || best.get(key) < plan.bars) best.set(key, plan.bars)
  }
  return windowsOf(best)
}
/** The windows by key (`"15"`: this symbol's; `"SPY@15"`), this symbol's first. */
const windowsOf = (best) => [...best.entries()].map(([key, bars]) => {
  const at = key.lastIndexOf('@')
  return { tf: key.slice(at + 1), bars, ...(at > 0 ? { symbol: key.slice(0, at) } : {}) }
}).sort((a, b) => (a.symbol || '').localeCompare(b.symbol || '') || Number(a.tf) - Number(b.tf))
/** The name a window's bars are handed over by (`ctx.lowerTf`). */
export const lowerTfKeyOf = (w) => (w.symbol ? `${w.symbol}@${w.tf}` : w.tf)

/** ⭐ EVERY WINDOW A CHART'S INSTANCES NEED, in one pass: the union of
 *  `lowerTfWindowsOf` over the (visible) instances' definitions, the deepest plan
 *  per store timeframe. ⛔ EMPTY — and therefore NO REQUEST — for a chart none of
 *  whose indicators reads below it: the test is one `meta.lowerTf` read per
 *  instance, never a tree walk. */
export function lowerTfWindowsNeeded(instances, defOf, chartTf, chartBarCount) {
  const best = new Map()
  for (const inst of Array.isArray(instances) ? instances : []) {
    if (!inst || inst.hidden === true) continue
    const saved = typeof defOf === 'function' ? defOf(inst.defId) : null
    // ⭐ (train e95, the 2b bind audit) as THIS instance's settings make the document: an unpicked knob arm's lower
    // timeframe is not fetched for (`knobBind.boundDocument` narrows `meta.lowerTf` with the pruned arms)
    const def = saved ? boundAtInputs(saved, inst.inputs) : null
    if (!def || !def.meta || !(def.meta.lowerTfBySetting === true || (Array.isArray(def.meta.lowerTfOther) && def.meta.lowerTfOther.length)
      || (Array.isArray(def.meta.lowerTf) && def.meta.lowerTf.length))) continue
    for (const w of lowerTfWindowsOf(def, chartTf, chartBarCount, inst.inputs)) {
      const key = lowerTfKeyOf(w)
      if (!best.has(key) || best.get(key) < w.bars) best.set(key, w.bars)
    }
  }
  return windowsOf(best)
}

/** One built series per (store bars, code, source) — the store entry's `bars`
 *  array is a stable object, so a paint that changes nothing rebuilds nothing. */
const _seriesMemo = new WeakMap()
function seriesFor(storeBars, code, sourceCode, listedOn = null, extended = false) {
  let byKey = _seriesMemo.get(storeBars)
  if (!byKey) { byKey = new Map(); _seriesMemo.set(storeBars, byKey) }
  const key = `${code}|${sourceCode}|${listedOn}|${extended}`
  if (!byKey.has(key)) byKey.set(key, intrabarSeries(storeBars, code, sourceCode, listedOn, extended))
  return byKey.get(key)
}

/** The supply `interpret` reads for one code: the series' bars, and the chart
 *  bars' groups (memoised per chart-bar array). */
function supplyOf(series, chartTf, list) {
  const memo = new WeakMap()
  return Object.freeze({
    bars: series.bars,
    closes: series.closes,
    groups(chartBars) {
      if (!Array.isArray(chartBars)) return []
      if (!memo.has(chartBars)) memo.set(chartBars, intrabarGroups(chartBars, series, chartTf, list))
      return memo.get(chartBars)
    },
  })
}
const _supplyMemo = new WeakMap() // series -> Map<chartTf, supply>

/**
 * Decide, for ONE binding, which of a document's lower-timeframe codes are served.
 *
 * @param {object} def  an installed definition
 * @param {object} ctx
 *   `tf`       the chart's own timeframe;
 *   `lowerTf`  Map storeTf → `{bars, status}` — the chart's OWN symbol at each
 *              store timeframe (`useLowerTfSources`). In the harness: Map
 *              `code:<code>` → `{bars, status, sourceCode}`, a committed capture
 *              and the timeframe it holds;
 *   `framed`   true when the instance computes on a calculation-timeframe frame.
 * @param {object} form  how the request is written, never a fact about the chart (so nothing of it is in `ctx`):
 *   `list`     true for the list form (`request.security_lower_tf`): `lowerTfListRefusal` decides, not `lowerTfRefusal`;
 *   `listedOn` the symbol's first trading day (yyyymmdd) where the caller knows it (`intrabarSeries`).
 * @returns {{supply: object, served: string[], refused: {code, refusal, reason}[]}|null}
 *   null when the document reads no lower timeframe.
 */
export function resolveLowerTf(def, ctx = {}, form = {}) {
  const codes = lowerTfCodesOf(def)
  if (!codes.length) return null
  const supply = {}
  const served = []
  const refused = []
  const no = (code, refusal, reason) => refused.push({ code, refusal, reason })
  const chartTf = String(ctx.tf)
  const have = ctx.lowerTf && typeof ctx.lowerTf.get === 'function' ? ctx.lowerTf : null
  for (const code of codes) {
    if (ctx.framed === true) {
      no(code, LOWER_TF_REFUSAL.FRAMED, `\`${code}\` is read below the chart's own timeframe, and this `
        + 'indicator computes on a different calculation timeframe')
      continue
    }
    const why = form.list === true ? lowerTfListRefusal({ code, base: chartTf }) : lowerTfRefusal({ code, base: chartTf })
    if (why) { no(code, why.code, why.why); continue }
    if (form.list !== true && !CHART_PERIODS.has(chartTf)) {
      no(code, LOWER_TF_REFUSAL.INTRADAY_CHART, `\`${code}\` on a \`${chartTf}\` chart is not read`)
      continue
    }
    // ⭐ keyed by STORE timeframe (the product: one window serves every code built
    // from it). A supplier that holds a different window per code — the vendor
    // harness, which has only what TradingView was captured at — keys it
    // `code:<code>` and names the timeframe it holds (`sourceCode`).
    const entry = have ? (have.get(`code:${code}`) || have.get(lowerTfSourceOf(code))) : null
    const bars = entry && Array.isArray(entry.bars) ? entry.bars : null
    if (!bars || !bars.length) {
      no(code, LOWER_TF_REFUSAL.NO_BARS, `this symbol's \`${lowerTfSourceOf(code)}\`-minute bars are not in hand`
        + (entry && entry.status ? ` (${entry.status})` : ''))
      continue
    }
    const sourceCode = entry.sourceCode ? String(entry.sourceCode) : lowerTfSourceOf(code)
    let series
    try {
      series = seriesFor(bars, code, sourceCode, Number.isInteger(form.listedOn) ? form.listedOn : null, form.extended === true)
    } catch (err) {
      no(code, LOWER_TF_REFUSAL.NO_BARS, String((err && err.message) || err))
      continue
    }
    let byTf = _supplyMemo.get(series)
    if (!byTf) { byTf = new Map(); _supplyMemo.set(series, byTf) }
    if (!byTf.has(chartTf)) byTf.set(chartTf, supplyOf(series, chartTf, form.list === true))
    supply[code] = byTf.get(chartTf)
    served.push(code)
  }
  return { supply, served, refused }
}

/** A stable signature of what `resolveLowerTf` would supply — for a compute memo
 *  that must recompute when an intraday window lands. '' when none is read. */
export function lowerTfSignature(def, lowerTf) {
  // (ENGINE 155: a run may read whichever of the bars in hand the member's settings name)
  const others = lowerTf && typeof lowerTf.keys === 'function' ? [...lowerTf.keys()].map(String).filter((k) => k.includes('@')).sort() : []
  const codes = [...others, ...lowerTfCodesOf(def), ...(def && def.meta && def.meta.lowerTfBySetting === true && lowerTf && typeof lowerTf.keys === 'function'
    ? [...lowerTf.keys()].map(String).filter((c) => lowerTfSourceOf(c)) : [])]
  if (!codes.length) return ''
  const seen = new Set()
  const parts = []
  for (const code of codes) {
    const src = code.includes('@') ? code : lowerTfSourceOf(code)
    if (seen.has(src)) continue
    seen.add(src)
    const e = lowerTf && typeof lowerTf.get === 'function' ? lowerTf.get(src) : null
    const bars = e && Array.isArray(e.bars) ? e.bars : null
    const last = bars && bars.length ? bars[bars.length - 1] : null
    parts.push(`${src}:${e ? e.status || '' : '-'}:${bars ? bars.length : 0}:${last ? `${last.t}/${last.c}` : ''}`)
  }
  return parts.join(',')
}
