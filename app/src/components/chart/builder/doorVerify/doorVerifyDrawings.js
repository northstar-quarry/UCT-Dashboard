// app/src/components/chart/builder/doorVerify/doorVerifyDrawings.js
//
// ⭐⭐ THE DOOR'S SELF-CHECK SEES A SCRIPT'S DRAWINGS (2026-12-09, frontier run 2026-12-09: event_memory-018,
// multi_part-005). The Create Indicator door answered "a label sits at the right-hand end of the line" and "writes a
// label at each state change" over scripts the chart drew NO label for: the engine had said so ("1 of 1 drawing
// elements in this script aren't supported yet"), but the self-check (`engine/doorVerify/doorVerifyEntry.js::answer`)
// reads plots and events only, so the door's one repair turn never heard it.
//
// This module is the bundle's entry since then (`scripts/build-door-verify.mjs`): it answers exactly as
// `doorVerifyEntry.answer` does and, for a Pine script the chart door draws on the host lane, adds `drawings`:
//
//   lost    the engine's own drawing-loss note (`memberPane/drawingLoss.js::drawingLossOf`, the question the dock's
//           paste check asks), or null
//   causes  up to 3 lost steps as the object pass named them (`{line, op, guard, why}`), so the repair is told WHICH
//           call and why
//   ops     how many drawing steps the host object program carries
//   live    what that program leaves on the chart after the last of these bars, by family (`{label, line, box,
//           table, other}`), from `engine/hostObjects.js::hostObjectRun`, the evaluation the chart's binder draws;
//           null when it was not run (no program) or could not run
//
// ⛔ THE ENGINE IS NOT CHANGED: its answer passes through untouched, `drawings` is beside it. ⛔ A RUNTIME-LANE script
// is skipped by the engine (`runtime-lane`), and stays skipped here: nothing is said about its drawings.
// ⛔ NEVER THROWS: a drawing question that fails is `drawings: null`, and the door then says nothing about drawings.
/* global process */ // (a bare `node` process: the bundle's entry, never a browser module)
import { answer as engineAnswer, checkedOf, columnsFrom, DOOR_VERIFY_ID, metaOf, formulaDefinition, pineDefinition, symbolOf } from '../../engine/doorVerify/doorVerifyEntry.js'
import { fetchableOtherSymbols } from '../../engine/otherSymbols.js'
import { dailyReadNeeds, dailyReadSupplyFor, scriptIntrabarNeeds, scriptIntrabarSupplyFor } from '../../engine/dailyReadSupply.js'
import { frameKey } from '../../engine/mtfProjection.js'
import { SOURCE_STATUS } from '../../engine/secondaryBars.js'
import { isBelowADay } from '../../engine/ast/interpret.js'
import { computeHeadless, headlessContextOf } from '../../engine/headlessCompute.js'
import { latchRuntimePanePermission } from '../../../../lib/runtimePanePermission.js'
import { latchRuntimeLists, latchRuntimeAdmission } from '../../engine/runtimeKill.js'
import { isStrategyWindowDefinition } from '../../engine/strategyWindow.js'
import { hostObjectReaderOpts, hostObjectRun } from '../../engine/hostObjects.js'
import { computeFor } from '../../engine/nativeRegistry.js'
import { carriesRunHalf, runHalfOf, runtimeObjectsOf } from '../../engine/runtime/runtimeObjects.js'
import { toRenderState } from '../../engine/objectRenderState.js'
import { drawnTexts } from '../../engine/objectTextContrast.js'
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { definitionOnChart } from '../../engine/ordinaryForm.js'
import { drawingLossOf } from '../memberPane/drawingLoss.js'
import { tableSpecOfDefinition } from '../authoring/tables.js'
import { outputTreeOf } from '../../engine/outputType.js'
import { printFormula } from '../../engine/ast/pine.js'

// ⭐⭐ (2026-12-11, 600 set A drawing_set-006 / strategy-001 / strategy-004) the chart's symbol as the chart binds it,
// ticker AND exchange: `symbolOf` lives beside `columnsOf` in `doorVerifyEntry.js` (the ONE authority), re-exported here.
export { symbolOf }

/** The request's chart: `{sym, tf, exchange}`. */
function whereOf(req) {
  return { sym: typeof req.sym === 'string' ? req.sym : '', tf: typeof req.tf === 'string' ? req.tf : 'D',
    exchange: typeof req.chartExchange === 'string' ? req.chartExchange : '',
    // ⭐⭐ (2026-12-12, canary strategy-008) the window a strategy's broker run starts from, the server's own
    // `bars_window` values, as the chart reads them (`/api/pine/history-window`)
    ...(Number.isInteger(req.strategyWindowBars) ? { historyWindowBars: req.strategyWindowBars } : {}),
    ...(Number.isInteger(req.listingDepthBars) ? { listingDepthBars: req.listingDepthBars } : {}),
    // ⭐⭐ (2026-12-21) the server's word that the member's DAILY chart of this symbol does not start at its listing
    ...(req.chartFromListing === false ? { fromListing: false } : {}) }
}

const FAMILIES = ['label', 'line', 'box', 'table']
const MAX_CAUSES = 3

/** The lost steps the object pass named, `{line, op, guard, why}`, at most `MAX_CAUSES`. */
function causesOf(pane) {
  const diag = (pane && pane.translation && pane.translation.objectDiagnostics) || {}
  const whys = Array.isArray(diag.guardRefusalWhy) ? diag.guardRefusalWhy.filter((w) => typeof w === 'string') : []
  const causes = Array.isArray(diag.dropCauses) ? diag.dropCauses : []
  return causes.filter((c) => c && typeof c === 'object').slice(0, MAX_CAUSES).map((c) => {
    const head = `${c.op}@${c.line}: ${c.guard} :: `
    const why = whys.find((w) => w.startsWith(head))
    return {
      line: Number.isInteger(c.line) ? c.line : null,
      op: typeof c.op === 'string' ? c.op : null,
      guard: typeof c.guard === 'string' ? c.guard : null,
      why: why ? why.slice(head.length).slice(0, 240) : null,
    }
  })
}

/** ⭐⭐ (2026-12-12) THE DRAWINGS ARE READ AS THE CHART READS THEM: the chart's own reader options (`hostObjectReaderOpts`,
 *  what `binder.js` hands) over the very context this check computed the columns with (`headlessContextOf`), the server's
 *  supply included. ⚰️ They were read with the timeframe and the symbol alone, so a label or a cell standing on another
 *  symbol counted as not drawn ("its labels draw nothing on any of these bars") while its plots had that symbol's bars. */
export function drawingReaderOpts(def, where, supply = {}) {
  return hostObjectReaderOpts(headlessContextOf(def, { tf: where.tf, symbol: symbolOf(where), ...supply }), undefined)
}

/** ⛔ Why "nothing is drawn" is not known here, or null: the run stands on fewer bars than the member's chart loads, and
 *  the object program withheld what depends on them (`objects:off-listing`). */
function unknownHere(run) {
  const by = run && run.withheldBy ? run.withheldBy : {}
  return Array.isArray(by['objects:off-listing']) && by['objects:off-listing'].length ? 'objects:off-listing' : null
}

/** ⭐ (2026-12-12, lane V) the chart a member starts with (`chartDefaults.js`), which a script's texts are judged on. */
export const DEFAULT_THEME = Object.freeze({ fg: '#706b5e', bg: '#17181a' })

/** Every text the script leaves on the chart with the colour behind it (`objectTextContrast.js::drawnTexts`), drawn by the
 *  chart's own render state (Pine's defaults included), or []. Never throws. */
function textsOf(def, bars, where, supply) {
  try {
    const host = hostObjectRun(def, bars, drawingReaderOpts(def, where, supply))
    if (!host || !host.run || !Array.isArray(host.run.live)) return []
    const state = toRenderState(host.run.live, { bars, tf: where.tf, theme: DEFAULT_THEME, pineVersion: host.reader.program.pineVersion })
    return drawnTexts(state, DEFAULT_THEME)
  } catch {
    return []
  }
}

/** ⭐⭐ (2026-12-12, lane G's holiday boxes) CAN THE MEMBER'S CHART START AT THE SYMBOL'S LISTING ON THIS TIMEFRAME? Only a DAILY one
 *  does (`engine/listingSeed.js::historyFromListingOf`, the chart's own rule: intraday history is capped, and a weekly or monthly
 *  start is not verified). ⚰️ This check said yes on every timeframe, so a script the bar-by-bar lane refuses on every 5-minute
 *  chart (`runtime:history-start`) was run here from its first bar and reported as drawn. */
// ⭐⭐ (2026-12-21, set d pine_edit-D004 on JPM 1D) …AND NOT EVERY DAILY CHART DOES. A daily chart starts at the listing only
// when its first bar is the symbol's first trading day (`historyFromListingOf`: exact), which a long-listed name's never is.
// ⚰️ This check said yes on every daily chart, so a bar-by-bar script the member's chart refused whole was run here from
// its first bar and passed. A run that rested on that start says so (`fromListing`), the server answers whether the
// member's chart has it (`listing_history.chart_from_listing`), and where it does not (`chartFromListing: false`) the
// script is run as that chart runs it. Unsaid, a daily chart is taken to reach the listing, as before.
const chartReachesListing = (where) => !!where && where.tf === 'D' && where.fromListing !== false

/** What the host object program leaves on the chart after the last bar: `{live: {family: count}}`, `{live: null,
 *  notChecked}` where none is known for want of data, or `{live: null}` when it could not run. */
function liveOf(def, bars, where, supply) {
  try {
    const host = hostObjectRun(def, bars, drawingReaderOpts(def, where, supply))
    if (!host || !host.run || !Array.isArray(host.run.live)) return { live: null }
    // (2026-12-12) on a chart that can never start at the listing the chart withholds them too: none is drawn, and that is known
    const why = host.run.live.length || !chartReachesListing(where) ? null : unknownHere(host.run)
    if (why) return { live: null, notChecked: why }
    const live = { label: 0, line: 0, box: 0, table: 0, other: 0 }
    for (const o of host.run.live) live[FAMILIES.includes(o && o.family) ? o.family : 'other'] += 1
    return { live }
  } catch {
    return { live: null }
  }
}

/** ⭐⭐ (2026-12-11, 600 set A drawing_set-006 / state_machine-001 / pine_edit-001) A WITHHELD PART IS A NAMED PART: the
 *  chart door's sentence names it in backticks ("`bgcolor` (line 17) is not drawn: ..."). The bar-by-bar lane's general
 *  notes ("Drawings: ... A kind of drawing whose result is not known exactly is not drawn") and an alert condition that
 *  lives under Alerts ("it is not drawn on the chart") name no part of THIS script the chart dropped, and read as one
 *  sent every runtime-lane script to the JavaScript lane as "not drawn". */
const WITHHELD_PART = /`[^`]+`[^.]*?\b(?:(?:is|are) not drawn|does not draw)\b/

/** ⭐⭐ (2026-12-11, house gallery market-direction-ftd) the parts of the script the chart door says it does NOT draw
 *  (its own disclosures, "`bgcolor` (line 34) is not drawn: ..."), as the member's chart says them. A background whose
 *  colour reads a carried `var` state was withheld while the reply described it. */
export function withheldOf(def) {
  const said = def && def.meta && Array.isArray(def.meta.disclosures) ? def.meta.disclosures : []
  const out = []
  for (const d of said) {
    // the chart door's disclosure is `{name, note}` (`memberPaneDefinition`: notes -> meta.disclosures)
    const text = typeof d === 'string' ? d
      : (d && typeof d.note === 'string' ? `${typeof d.name === 'string' ? `${d.name}: ` : ''}${d.note}` : '')
    if (WITHHELD_PART.test(text)) out.push(text.slice(0, 240))
  }
  return out.slice(0, 4)
}

// ⭐⭐ (2026-12-11, picture round 6) WHERE EACH DRAWING STANDS, for the picture door's render-and-compare
// (`api/services/picture_compare.py`): the boxes, lines, labels and tables the host object program leaves on the chart
// after the last bar, each with its family and its props in the bundle's own words (bar-index coordinates; a drawing
// placed by `xloc.bar_time` is left out: the render places by bar), at most `max`. Asked for (`placed: <max>`), never
// sent otherwise: the self-check's answer is unchanged.
const PLACED_FAMILIES = ['label', 'line', 'box', 'table']

/** The placed drawings `[{kind, props, cells?}]` (at most `max`), or null when they could not be computed. */
export function placedOf(def, bars, where, max, supply = {}) {
  try {
    const host = hostObjectRun(def, bars, drawingReaderOpts(def, where, supply))
    if (!host || !host.run || !Array.isArray(host.run.live)) return null
    if (!host.run.live.length && unknownHere(host.run)) return null
    const out = []
    for (const o of host.run.live) {
      if (out.length >= max) break
      if (!o || !PLACED_FAMILIES.includes(o.family) || !o.props || o.props.xloc === 'bar_time') continue
      out.push({ kind: o.family, props: { ...o.props }, ...(o.family === 'table' ? { cells: o.cells || [] } : {}) })
    }
    return out
  } catch {
    return null
  }
}

/** ⭐⭐ (2026-12-31, lane_specific-005) THE DRAWINGS OF A SCRIPT WHOSE RUN HALF MAKES THEM (`compute.runtimeObjects`): its plots are
 *  formulas, and the chart draws its tables and lines from the bar-by-bar run wherever that run is served here
 *  (`nativeRegistry.withRunHalf`). ⚰️ This check read the host half's own loss note, so a table the member's chart draws in
 *  full was told to them as "the chart does not draw all of this script's tables". `{live, rested}`, or null where the run
 *  is not served (the host half stands, and its loss is true). `rested`: the run started at the symbol's listing. */
function runHalfDrawings(def, bars, where, supply) {
  if (!carriesRunHalf(def)) return null
  const fromListing = chartReachesListing(where)
  const cols = computeFor(checkedOf(def), bars, undefined,
    headlessContextOf(def, { tf: where.tf, symbol: symbolOf(where), historyFromListing: fromListing, ...supply }))
  const half = runHalfOf(cols), drawn = runtimeObjectsOf(cols)
  if (!half || half.state !== 'served' || !drawn) return null
  const live = { label: 0, line: 0, box: 0, table: 0, other: 0 }
  for (const o of drawn.live) live[FAMILIES.includes(o && o.family) ? o.family : 'other'] += 1
  return { live, rested: fromListing }
}

/** The drawing facts of a Pine script the chart door draws on the host lane, or null. Never throws. */
export function drawingsOf(source, bars, where = {}, supply = {}) {
  try {
    const pane = memberPaneDefinition({ source, id: DOOR_VERIFY_ID, name: 'script' })
    const def = definitionOnChart(pane, chartReachesListing(where))
    if (!def) return null
    const ops = def.objects && Array.isArray(def.objects.ops) ? def.objects.ops.length : 0
    const run = runHalfDrawings(def, bars, where, supply)
    if (run) return { lost: null, causes: [], ops: Math.max(ops, 1), live: run.live, texts: [], withheld: withheldOf(def), ...(run.rested ? { rested: true } : {}) }
    return {
      lost: drawingLossOf(pane),
      causes: causesOf(pane),
      ops,
      ...(ops > 0 ? liveOf(def, bars, where, supply) : { live: null }),
      texts: ops > 0 ? textsOf(def, bars, where, supply) : [],
      withheld: withheldOf(def),
    }
  } catch {
    return null
  }
}

// ⭐⭐ (2026-12-10, 600-idea eval) A RUNTIME-LANE SCRIPT IS CHECKED TOO. The chart draws a script the host lane declines
// (a `var` that carries forward with no window, drawings the host program cannot hold) through the RUNTIME lane, for
// every member the server permits (`runtime_definitions.pane_permitted`, stage `all` in production). This process had
// no member, so the permission latch (`lib/runtimePanePermission.js`, fed by the auth payload in a browser) was never
// set: the chart door refused every such script and NO runtime-lane build was ever self-checked. Now the server sends
// the member's own answer (`runtimePermitted`), latched here as the browser latches it, and on the engine's
// `runtime-lane` skip the script is computed by the SAME exported `columnsOf` / `metaOf` (`computeHeadless`, the chart's
// one run for either lane). ⛔ The engine is not changed. ⛔ Not permitted, nothing changes: the skip stands.

/** Did the server send the other symbols' bars (`otherBars`)? */
const isSupplied = (req) => !!(req && req.otherBars && typeof req.otherBars === 'object')

/** ⭐⭐ (2026-12-11) THE SERVER'S SUPPLY, as the chart has it: the other symbols' bars (`otherBars`), and our store's
 *  exchange for each (`exchanges`, what the chart reads from `/api/ticker-meta` through `useOtherSymbolExchanges`).
 *  Without the exchange a bare `request.security("SPY", ...)` is refused `other-symbol:bare` (C29: a bare ticker is the
 *  listing its witnessed exchange spelling reads), so no such Pine build was ever checked. */
function supplyOf(req) {
  if (!isSupplied(req)) return {}
  const ex = req.exchanges && typeof req.exchanges === 'object' ? req.exchanges : {}
  const exchangeOf = (k) => (typeof ex[k] === 'string' && ex[k] ? ex[k] : null)
  return { otherBars: req.otherBars, exchangeOf }
}

/** A runtime-lane run's columns `{key: (number|null)[]}`, or a skip. The chart runs these from the symbol's listing
 *  (`historyFromListing`, as the oracle and the chart's runtime door do); `doorVerifyEntry.columnsOf` does not pass it
 *  (a host-lane run never needs it), and a carried-forward `var` then refuses `runtime:history-start`. */
function runtimeColumnsOf(def, bars, { sym, tf, exchange, historyWindowBars, listingDepthBars, fromListing }, supply = {}) {
  let out
  try {
    // ⭐⭐ a strategy document is handed the chart's window, and only a strategy (`binder.js`, `isStrategyWindowDefinition`):
    // ⚰️ without it every Pine strategy was told "the chart refuses to draw it" where the member's chart draws it
    const window = isStrategyWindowDefinition(def) ? { historyWindowBars, listingDepthBars } : {}
    out = computeHeadless(checkedOf(def), bars, { tf, symbol: symbolOf({ sym, exchange }), events: true, historyFromListing: chartReachesListing({ tf, fromListing }), ...window, ...supply })
  } catch (err) {
    return { skip: 'compute-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
  if (!out || !Array.isArray(out.outputs)) {
    // (2026-12-11) the refusal's own sentence rides with its code: the door says it and its repair is told WHY
    const message = out && out.refusal && typeof out.refusal.message === 'string' ? out.refusal.message.slice(0, 300) : ''
    return { skip: (out && out.refusal && out.refusal.code) || 'refused', ...(message ? { why: message } : {}) }
  }
  return { columns: columnsFrom(out) }
}

/** The run of a script the chart door hands to the runtime lane, in `doorVerifyEntry.answer`'s shape, or a skip. */
export function runtimeAnswer(req) {
  try {
    const bars = Array.isArray(req.bars) ? req.bars : []
    const where = whereOf(req)
    const pane = memberPaneDefinition({ source: req.source, id: DOOR_VERIFY_ID, name: 'script' })
    // ⭐⭐ (2026-12-12) the lane is the chart's choice: off the listing a costly script is drawn by its ordinary form
    const def = definitionOnChart(pane, chartReachesListing(where))
    if (!def) return { ok: false, skip: 'pine-refused' }
    // ⭐⭐ (2026-12-11) a runtime-lane script reading another symbol names the keys it needs, as the host lane's skip
    // does (`suppliedAnswer`), and runs with the server's supply: without it every such script ran with no bars there
    const keys = fetchableOtherSymbols(def)
    if (keys.length && !isSupplied(req)) return { ok: false, skip: 'runtime:other-symbol-needs', needs: keys }
    const supply = supplyOf(req)
    const t0 = Date.now()
    const full = runtimeColumnsOf(def, bars, where, supply)
    if (full.skip) return { ok: false, skip: `runtime:${full.skip}`, why: full.why, runtimeError: full.skip === 'compute-threw' }
    const ms = Date.now() - t0
    const cut = Number.isInteger(req.cut) && req.cut > 0 ? req.cut : 0
    let prefix = null
    if (cut && bars.length > 2 * cut && ms <= (Number.isFinite(req.rerunMs) ? req.rerunMs : 500)) {
      const p = runtimeColumnsOf(def, bars.slice(0, bars.length - cut), where, supply)
      prefix = p.skip ? null : p.columns
    }
    const ran = def.compute.kind === 'runtime'
    // (2026-12-21) a run that started at these bars' first bar AS the symbol's listing: true only of a chart that starts there
    const rested = ran && def.meta && def.meta.runtimeHistory === 'listing' && chartReachesListing(where)
    return { ok: true, ...(ran ? { lane: 'runtime' } : {}), ...(rested ? { fromListing: true } : {}), meta: metaOf(def), columns: full.columns, prefix, ms,
      drawings: ran ? { withheld: withheldOf(def) } : drawingsOf(req.source, bars, where, supply) }
  } catch (err) {
    return { ok: false, skip: 'runtime-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
}

// ⭐⭐ (2026-12-11, slice 9e23a7 volume-012) WHY THE CHART REFUSES A PINE SCRIPT, in the chart door's own words: the
// engine entry says only `pine-refused`, so a script the member's chart draws NOTHING of (`budget:lookback`: "its plot
// `HVE` needs 5000 bars of history behind every bar") went out as if it worked. The door's own refusal (`guard`,
// `reason`) rides on the skip; the server decides which a rewrite can fix (`door_self_verify.REPAIRABLE_REFUSALS`).
function refusalOf(req, out) {
  try {
    const pane = memberPaneDefinition({ source: req.source, id: DOOR_VERIFY_ID, name: 'script' })
    if (!pane || pane.ok === true) return out
    const guard = typeof pane.guard === 'string' ? pane.guard : (typeof pane.code === 'string' ? pane.code : '')
    const why = typeof pane.reason === 'string' ? pane.reason : (typeof pane.why === 'string' ? pane.why : '')
    return { ...out, guard, why: why.slice(0, 300) }
  } catch {
    return out
  }
}

// ⭐⭐ (2026-12-11, data-fed self-verify, the formula / Pine half) A BUILD THAT READS ANOTHER SYMBOL IS RUN TOO. The engine
// entry runs a build on the chart's bars alone, so a read of SPY, a breadth series or a data series refused (`other-
// symbol:*`) and the check skipped it: 62 of the 117 unverified formula patches in the 600 set A read only another
// symbol. The chart fetches exactly `fetchableOtherSymbols(def)`; here those keys are named back to the server
// (`needs`), which reads their bars from its store and asks again with them (`otherBars`), and the build is computed
// by the chart's own `computeHeadless` with that supply.
function definitionOf(req, where) {
  if (req.lane === 'formula') {
    return formulaDefinition(req.envelope, where, { working: req.working === undefined ? null : req.working, revision: req.revision })
  }
  return req.lane === 'pine' ? pineDefinition(req.source) : { skip: 'unknown-lane' }
}

// ⭐⭐ (2026-12-12) A DAILY VALUE READ ON AN INTRADAY CHART (yesterday's high, the daily ATR, the 200-day average) IS RUN TOO. The
// chart fetches the symbol's DAILY bars beside its own (`dailyReadSupply.js`); this check had none, so every such build was
// skipped (`daily-read:no-daily-bars`), unsaid. The symbols are named to the server (`dailyNeeds`), it sends their daily
// bars (`dailyBars`), and the chart's own supply places them: the last FINISHED day on each bar.
// (2026-12-22) and a month read on a weekly chart, on the days inside each week (`scriptIntrabarNeeds`).
const dailyNeedsOf = (def, where) => (isBelowADay(where.tf) ? dailyReadNeeds(def, where.sym) : scriptIntrabarNeeds(def, where.sym, where.tf))
const dailyBarsOf = (req) => (req && req.dailyBars && typeof req.dailyBars === 'object' ? req.dailyBars : null)

function dailyFrameOf(def, where, req) {
  const sent = dailyBarsOf(req)
  if (!sent || !dailyNeedsOf(def, where).length) return {}
  const frames = new Map(Object.entries(sent).map(([k, bars]) => [frameKey('D', k),
    { status: SOURCE_STATUS.AVAILABLE, bars, newestBarIsForming: req.dailyNewestFinal !== true }]))
  if (!isBelowADay(where.tf)) {
    const intra = scriptIntrabarSupplyFor(def, frames, where.sym, where.tf)
    return intra && !intra.pending ? { intrabarDays: intra.bars, intrabarSymbols: intra.symbols } : {}
  }
  const daily = dailyReadSupplyFor(def, frames, where.sym, where.tf, {}, { symbol: symbolOf(where) })
  return daily && daily.frame ? { dailyFrame: daily.frame } : {}
}

function suppliedColumns(def, bars, where, req) {
  let out
  try {
    out = computeHeadless(checkedOf(def), bars, { tf: where.tf, symbol: symbolOf(where), events: true, ...supplyOf(req),
      ...dailyFrameOf(def, where, req) })
  } catch (err) {
    return { skip: 'compute-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
  if (!out || !Array.isArray(out.outputs)) return { skip: (out && out.refusal && out.refusal.code) || 'refused' }
  return { columns: columnsFrom(out) }
}

/** A build that reads other symbols: the keys it needs (no `otherBars` yet), or its run with them. null otherwise. */
export function suppliedAnswer(req, out) {
  try {
    const where = whereOf(req)
    const built = definitionOf(req, where)
    if (!built || !built.definition) return null
    const keys = fetchableOtherSymbols(built.definition)
    const days = dailyNeedsOf(built.definition, where)
    if (!keys.length && !days.length) return null
    if ((keys.length && !isSupplied(req)) || (days.length && !dailyBarsOf(req))) {
      return { ...out, ...(keys.length ? { needs: keys } : {}), ...(days.length ? { dailyNeeds: days } : {}) }
    }
    const bars = Array.isArray(req.bars) ? req.bars : []
    const full = suppliedColumns(built.definition, bars, where, req)
    if (full.skip) return { ok: false, skip: `supplied:${full.skip}`, why: full.why }
    // ⭐⭐ (2026-12-11, gallery market-direction-ftd) the supplied run keeps a Pine script's drawing facts, as a chart-only
    // run does (`answer`): the chart door's "is not drawn" disclosures were never read on a data-fed build
    const drawings = req.lane === 'pine' ? drawingsOf(req.source, bars, where, supplyOf(req))
      : formulaDrawings(req, bars, where).drawings
    return { ok: true, meta: metaOf(built.definition), columns: full.columns, prefix: null, supplied: keys,
      ...(drawings !== undefined ? { drawings } : {}) }
  } catch {
    return null
  }
}

/** (2026-12-22) A month read on a weekly chart answers without the days inside its weeks too (the weeks are grouped), so
 *  nothing fails: the days are asked for all the same, and the build is checked on what the member's chart draws. */
function monthsOnDaysAnswer(req, out) {
  if (!out || out.ok !== true || !req || req.lane !== 'formula' || req.tf !== 'W') return null
  return suppliedAnswer(req, { ok: false, skip: 'daily-read:no-daily-bars' })
}

/** ⭐⭐ (2026-12-11, gallery market-direction-ftd) WHAT THE CHART DOES NOT DRAW IS A FACT ABOUT THE SCRIPT, NOT ABOUT A RUN:
 *  a skipped run (another symbol's bars not supplied) still carries the chart door's own "is not drawn" disclosures. */
function withheldOnSkip(req, out) {
  try {
    if (!req || req.lane !== 'pine') return out
    const pane = memberPaneDefinition({ source: req.source, id: DOOR_VERIFY_ID, name: 'script' })
    const withheld = pane && pane.ok === true && pane.definition ? withheldOf(pane.definition) : []
    return withheld.length ? { ...out, withheld } : out
  } catch {
    return out
  }
}

/** (2026-12-12) What a FORMULA's own table, labels or boxes leave on the chart, `{ops, live}` as a Pine script's facts say
 *  it, so the self-check's line names the table instead of "0 lines plot". `{}` for a build with no drawing program. A fact
 *  for the words only: no finding reads it. */
function formulaDrawings(req, bars, where) {
  const built = definitionOf(req, where)
  const def = built && built.definition
  const ops = def && def.objects && Array.isArray(def.objects.ops) ? def.objects.ops.length : 0
  return ops > 0 ? { drawings: { ops, ...liveOf(def, bars, where, supplyOf(req)) } } : {}
}

/** ⭐⭐ (2026-12-12, canary stats_table-008: a "Longest recovery" row with no number beside it, in 7 of 16 turns, described as if it
 *  had one) THE VALUE CELLS OF A FORMULA'S TABLE, each with the output it shows and the words beside it, so the server can say
 *  which have nothing to show on the newest bar. Null for no table, or for one not written by this door. */
export function tableCellsOf(def) {
  const spec = tableSpecOfDefinition(def)
  if (!spec || spec === 'imported') return null
  const words = spec.cells.filter((c) => typeof c.text === 'string' && c.text.trim())
  return spec.cells.filter((c) => typeof c.output === 'string').map((c) => {
    const left = words.filter((w) => w.row === c.row && w.col < c.col).sort((a, b) => b.col - a.col)[0]
    const head = words.filter((w) => w.col === c.col && w.row < c.row).sort((a, b) => a.row - b.row)[0]
    const label = [left && left.text.trim(), head && head.text.trim()].filter(Boolean).join(', ')
    return { key: c.output, ...(label ? { label } : {}) }
  })
}

/** A part of a formula that only means something inside `accum` (its `self`), so it cannot be computed alone. */
const needsSelf = (t) => (t.type === 'series' && t.name === 'self')
  || (t.type === 'call' && t.name === 'accum' ? needsSelf(t.args[0]) : (t.args || []).some(needsSelf))
const MAX_PARTS = 120
const MAX_BLANK_CELLS = 3

/** ⭐⭐ WHICH PART OF A FORMULA HAS NO VALUE: the smallest part with none on any bar whose own inputs all have some, as written,
 *  with the engine's own name for what it withheld. Null when none stands out (or it cannot be computed alone). */
export function blankPartOf(def, key, bars, where, supply = {}) {
  try {
    const nodes = []
    const walk = (t) => {
      if (!t || typeof t !== 'object' || !t.type || needsSelf(t) || nodes.length >= MAX_PARTS) return -1
      const at = nodes.push({ t }) - 1
      nodes[at].kids = (t.args || []).map(walk).filter((k) => k >= 0)
      return at
    }
    if (walk(outputTreeOf(def, key)) < 0 || nodes.length >= MAX_PARTS) return null
    const parts = { ...def, objects: undefined, events: undefined, plots: nodes.map((n, i) => ({ key: `n${i}`, style: 'line' })),
      compute: { kind: 'ast', trees: Object.fromEntries(nodes.map((n, i) => [`n${i}`, n.t])) } }
    const out = computeHeadless(parts, bars, { tf: where.tf, symbol: symbolOf(where), ...supply })
    if (!out || !Array.isArray(out.outputs)) return null
    const byKey = new Map(out.outputs.map((o) => [o.key, o]))
    const some = nodes.map((n, i) => (byKey.get(`n${i}`)?.values || []).some((v) => v !== null && Number.isFinite(v)))
    // (a deliberate `na`, written 0/0, has none by design)
    const at = nodes.findIndex((n, i) => !some[i] && n.kids.length && n.kids.every((k) => some[k])
      && !(n.t.name === '/' && n.kids.length === 2 && n.kids.every((k) => nodes[k].t.type === 'num')))
    if (at < 0) return null
    const code = (byKey.get(`n${at}`).withheld || []).map((w) => w.code)[0]
    return { part: printFormula(nodes[at].t).slice(0, 240), ...(code ? { code } : {}) }
  } catch {
    return null
  }
}

function withCells(req, out) {
  try {
    if (!out || out.ok !== true || !req || req.lane !== 'formula') return out
    const where = whereOf(req)
    const def = definitionOf(req, where).definition
    const cells = def ? tableCellsOf(def) : null
    if (!cells || !cells.length) return out
    if (req.parts !== true) return { ...out, cells }
    // asked on the longer run only: an early blank is usually a warm-up
    const blank = [...new Set(cells.map((c) => c.key))]
      .filter((k) => Array.isArray(out.columns[k]) && !out.columns[k].some((v) => v !== null)).slice(0, MAX_BLANK_CELLS)
    const why = new Map(blank.map((k) => [k, blankPartOf(checkedOf(def), k, req.bars, where, { ...supplyOf(req), ...dailyFrameOf(def, where, req) })]))
    return { ...out, cells: cells.map((c) => (why.get(c.key) ? { ...c, ...why.get(c.key) } : c)) }
  } catch {
    return out
  }
}

/** `doorVerifyEntry.answer`, and for a Pine script or a formula it computed, its `drawings`; for a formula, its table's `cells`.
 *  Never throws. */
export function answer(req) { return withCells(req, answerOf(req)) }

function answerOf(req) {
  if (req && req.lane === 'pine' && req.runtimePermitted === true) {
    latchRuntimePanePermission({ pine_runtime_pane_enabled: true })
    // the server's lists and this script's verdict, latched as the browser latches its own reads of them
    if (req.runtimeLists && typeof req.runtimeLists === 'object') latchRuntimeLists(req.runtimeLists)
    const adm = req.runtimeAdmission
    if (adm && typeof adm === 'object' && typeof adm.sha256 === 'string') latchRuntimeAdmission(adm.sha256, adm)
  }
  const out = engineAnswer(req)
  if (out && out.ok === false && out.skip === 'runtime-lane' && req && req.runtimePermitted === true) {
    return runtimeAnswer(req)
  }
  if (out && out.ok === false && out.skip === 'pine-refused' && req && req.lane === 'pine') return refusalOf(req, out)
  if (out && out.ok === false && req && (req.lane === 'formula' || req.lane === 'pine')
      && /^(other-symbol|request|sym|daily-read)[:-]/.test(String(out.skip || ''))) {
    const supplied = suppliedAnswer(req, out)
    if (supplied && supplied.ok === true) return supplied
    if (supplied) return withheldOnSkip(req, supplied)
  }
  if (out && out.ok === false) return withheldOnSkip(req, out)
  const months = monthsOnDaysAnswer(req, out)
  if (months) return months.ok === true ? months : withheldOnSkip(req, months)
  try {
    if (!out || out.ok !== true || !req || (req.lane !== 'pine' && req.lane !== 'formula')) return out
    const bars = Array.isArray(req.bars) ? req.bars : []
    const where = whereOf(req)
    if (req.lane === 'formula') return { ...out, ...formulaDrawings(req, bars, where) }
    const drawings = drawingsOf(req.source, bars, where)
    const max = Number.isInteger(req.placed) && req.placed > 0 ? Math.min(req.placed, 1000) : 0
    if (max && drawings && drawings.ops > 0) {
      const pane = memberPaneDefinition({ source: req.source, id: DOOR_VERIFY_ID, name: 'script' })
      const def = pane && pane.ok === true ? pane.definition : null
      drawings.placed = def ? placedOf(def, bars, where, max) : null
    }
    return { ...out, drawings, ...(drawings && drawings.rested ? { fromListing: true } : {}) }
  } catch {
    return out
  }
}

/** The process: stdin -> `answer` -> stdout, as `doorVerifyEntry.main` (the network refused before anything runs;
 *  exit once answered: modules of the chart's graph keep timers alive). */
export async function main() {
  globalThis.fetch = async () => { throw new Error('door-verify: no network in this process') }
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  let req = null
  try { req = JSON.parse(raw) } catch { req = null }
  process.stdout.write(JSON.stringify(req ? answer(req) : { ok: false, skip: 'bad-request' }), () => process.exit(0))
}
