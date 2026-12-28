// ⚡⚡ (2026-12-28, the press profile, design A, part 2) THE ANSWER STAMPS (useBarSnapshot ANSWER_STAMP_FIELDS). A flip that
// proved the shown layer's bars the store's of now defers that layer's catch-up to after the paint when the snapshot it
// drew differs from the store's ONLY in `verifiedThrough` / `completeThrough` (chart/pressSwitch `pressLateCatchUpOn`).
// That is sound only while NOTHING DRAWS from those two. This rail is the list of who reads them:
//   A1 the two functions: sameDrawnFields is sameNonBarFields less the two stamps (a copy differing only in a stamp is
//      the same; in ANY other compared field, the forming flag or the developing bar, it is not); sameNonBarFields still
//      compares the stamps (the switch-off rule, and olderRowsOnly's)
//   A2 sameShownFields follows the switch; shownFieldMoved names the field that keeps a catch-up in the press
//   A3 the released fields are exactly the two stamps, each still one of the compared fields; every other "the server
//      has answered" mark stays compared, with the reason it draws
//   A4 EVERY READER: each non-test source under src/ that names a stamp in code is listed here with what it does with it,
//      and none draws from it. A new reader, or a new read in a chart-side file, fails this test: decide whether it draws;
//      if it does, the stamp it reads is no stamp any more (take it out of ANSWER_STAMP_FIELDS)
//   A5 the chart's own chain: the bar snapshot reaches React through ONE hook (useBarSnapshotBars); it hands the stamps
//      on only as data.verified_through / data.complete_through; StockChart reads data.verified_through into the
//      currentness verdict and nothing reads data.complete_through; the verdict goes to attributes and a diagnostic only
//   A6 the three "answered" values the hook reads beside the snapshot (`_answered`, `_answeredAt`, `_sessAnswered`) are
//      read only by the timeframe-press and session-press holds and the empty-answer note: never by a chart that drew
//   A8 (the second review, E4) who imports the store's rules at all: the files outside the store, the names the chart's
//      hook takes, and that no chart file takes one of the four other rules that read the live proof. A7 also pins the
//      hook's own `provisional` (it needs a local-only copy) and the three gates as written
//   A9 (the review of #6688) every import from the bar store by a file under components/, module by module and name by
//      name; the hook never reaches into the store facade; no chart file imports the status rule
//   A7 (the review of #6671, finding 1) THE PROOF READ ON THE LIVE ENTRY. The store's prefetch.edgeSettled reads the live
//      entry's `verifiedThrough` / `verifiedAt` and the chart's hook calls it WHILE RENDERING; for a local copy (status
//      provisional) it chooses the rows drawn. So the stamps are released only between two snapshots that both hold a
//      server answer (A2), and every chart-side call of edgeSettled, devWrittenStale (reads the rendered snapshot's
//      verifiedThrough) and heldRowsWhole (reads its sealedSpans) is listed here with the condition that keeps it away from
//      a chart that drew an answered key: a provisional status or a local-only copy (both need restSeen false), or a hold
//      of a timeframe or session press. A new call site fails this test
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ANSWER_STAMP_FIELDS, SNAPSHOT_FIELDS_COMPARED, sameNonBarFields, sameDrawnFields, sameShownFields, shownFieldMoved } from './useBarSnapshot'
import { __setPressLateCatchUpForTests } from '../../components/chart/pressSwitch'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..', '..')

afterEach(() => { __setPressLateCatchUpForTests(null) })

const snap = (o = {}) => Object.freeze({
  key: 'AAA|5', sym: 'AAA', tf: '5', tailStatus: 'verified', verifiedThrough: 100, completeThrough: 90, error: null, status: 'current',
  restSeen: true, deviceRows: true, deviceExt: false, noDataReason: null, grid: 'g', cacheKey: 'k', extGapFrom: null,
  newestForming: Object.freeze({ t: 95, forming: false }), developing: Object.freeze({ t: 95, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }),
  bars: [], ...o,
})
/** one value per compared field that differs from `snap()`'s */
const OTHER = {
  sym: 'BBB', tf: '15', tailStatus: 'provisional', verifiedThrough: 101, completeThrough: 91, error: 'warming', status: 'updating',
  restSeen: false, deviceRows: false, deviceExt: true, noDataReason: 'x', grid: 'h', cacheKey: 'j', extGapFrom: 5,
  newestForming: Object.freeze({ t: 95, forming: true }), developing: Object.freeze({ t: 95, o: 1, h: 2, l: 0.5, c: 1.6, v: 10 }),
}

describe('the answer stamps', () => {
  it('A1 sameDrawnFields is sameNonBarFields less the two stamps', () => {
    const a = snap()
    expect(Object.keys(OTHER).sort(), 'NON-VACUITY: every compared field has a differing value here').toEqual([...SNAPSHOT_FIELDS_COMPARED].sort())
    for (const k of SNAPSHOT_FIELDS_COMPARED) {
      const b = snap({ [k]: OTHER[k] })
      expect(sameNonBarFields(a, b), `sameNonBarFields ignores ${k}`).toBe(false)
      expect(sameDrawnFields(a, b), `${k}: ${ANSWER_STAMP_FIELDS.includes(k) ? 'a stamp alone is not a drawn difference' : 'a drawn field was released'}`)
        .toBe(ANSWER_STAMP_FIELDS.includes(k))
    }
    expect(sameDrawnFields(a, snap({ verifiedThrough: 101, completeThrough: 91 })), 'both stamps').toBe(true)
    expect(sameDrawnFields(a, snap({ verifiedThrough: null })), 'a stamp gone').toBe(true)
    expect(sameDrawnFields(a, snap({ verifiedThrough: 101, status: 'updating' })), 'a stamp and a drawn field').toBe(false)
    expect(sameDrawnFields(a, snap({ newestForming: Object.freeze({ t: 95, forming: false, unconfirmed: true }) })), 'the unconfirmed flag').toBe(false)
    expect(sameDrawnFields(a, snap({ developing: null })), 'the developing bar gone').toBe(false)
    expect(sameDrawnFields(a, a)).toBe(true)
    expect(sameDrawnFields(a, snap())).toBe(true)
    expect(sameDrawnFields(a, null)).toBe(false)
    expect(sameDrawnFields(null, a)).toBe(false)
  })

  it('A2 sameShownFields follows the switch; shownFieldMoved names what keeps a catch-up in the press', () => {
    const a = snap()
    const stamped = snap({ verifiedThrough: 101 })
    const drawn = snap({ verifiedThrough: 101, status: 'updating' })
    __setPressLateCatchUpForTests(false)
    expect(sameShownFields(a, stamped), 'off: a stamp is a difference, as before').toBe(false)
    expect(shownFieldMoved(a, stamped)).toBe('verifiedThrough')
    expect(shownFieldMoved(a, snap({ completeThrough: 91 }))).toBe('completeThrough')
    __setPressLateCatchUpForTests(true)
    expect(sameShownFields(a, stamped), 'on: only a stamp moved').toBe(true)
    expect(shownFieldMoved(a, stamped)).toBe(null)
    expect(sameShownFields(a, drawn), 'on: a drawn field moved with the stamp').toBe(false)
    expect(shownFieldMoved(a, drawn)).toBe('status')
    // ⛔ (the review of #6671, finding 1) released only between two snapshots that BOTH hold a server answer: a local
    // copy's proof chooses the rows it draws (A7), so there a stamp is a difference, switch on or off
    const local = snap({ restSeen: false, status: 'provisional' })
    for (const [k, v] of [['verifiedThrough', 101], ['completeThrough', 91], ['verifiedThrough', null]]) {
      const moved = snap({ restSeen: false, status: 'provisional', [k]: v })
      expect(sameDrawnFields(local, moved), `NON-VACUITY: only ${k} moved`).toBe(true)
      expect(sameShownFields(local, moved), `on: a local copy (no server answer) had ${k} released`).toBe(false)
      expect(shownFieldMoved(local, moved)).toBe(k)
    }
    // ...and so is the answer's arrival itself (the drawn snapshot local, the store's answered; or the reverse)
    expect(sameShownFields(local, snap({ status: 'provisional', verifiedThrough: 101 })), 'on: the drawn copy is local').toBe(false)
    expect(sameShownFields(snap({ verifiedThrough: 101 }), snap({ restSeen: false })), 'on: the store entry is local').toBe(false)
    expect(shownFieldMoved(snap({ verifiedThrough: 101 }), snap({ restSeen: false })), 'the stamp is compared again').toBe('verifiedThrough')
    // (a snapshot that names no restSeen at all holds no answer)
    expect(sameShownFields(snap({ restSeen: undefined }), snap({ restSeen: undefined, verifiedThrough: 101 }))).toBe(false)
    expect(shownFieldMoved(a, snap({ newestForming: null }))).toBe('newestForming')
    expect(shownFieldMoved(a, snap({ developing: null }))).toBe('developing')
    expect(shownFieldMoved(a, a)).toBe(null)
    expect(shownFieldMoved(a, null)).toBe('snapshot')
  })

  it('A3 the released fields are the two stamps and nothing else', () => {
    expect([...ANSWER_STAMP_FIELDS]).toEqual(['verifiedThrough', 'completeThrough'])
    for (const k of ANSWER_STAMP_FIELDS) expect(SNAPSHOT_FIELDS_COMPARED, `${k} is no longer compared at all`).toContain(k)
    // the marks a server answer also moves, and what each draws: they stay in the press (sameDrawnFields compares them)
    const STAYS = {
      restSeen: 'the chart reads the answer only with it (useBarSnapshotBars `data`): the forming flag reaches every run, the developing bar becomes drawable, the local copy paint rules stop applying',
      deviceRows: 'moves without the rows only when a device copy joins, which the device rules judge before a paint',
      tailStatus: 'the tail verdict the chart reads (data.tail_status) and the store derives `status` from',
      status: 'which rows the chart chooses (stale context, the paint rules)',
      error: 'the chart error and no-data states',
      newestForming: 'the forming flag in every indicator and strategy run',
      developing: 'the newest candle',
    }
    for (const k of Object.keys(STAYS)) {
      expect(ANSWER_STAMP_FIELDS, `${k} was released: ${STAYS[k]}`).not.toContain(k)
      expect(sameDrawnFields(snap(), snap({ [k]: OTHER[k] })), k).toBe(false)
    }
  })
})

// ── the readers ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const TOKENS = ['verifiedThrough', 'completeThrough', 'verified_through', 'complete_through']
// (A7) the store's functions that read the proof for a caller: `edgeSettled(` the live entry's, `devWrittenStale(` the
// snapshot's it is handed; (A5) the two attributes the currentness verdict is written to
const PROOF_CALLS = ['edgeSettled(', 'devWrittenStale(']
const VERDICT_ATTRS = ['data-bar-currentness', 'data-live-badge']
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const isTest = (rel) => /\.test\.|(^|\/)__tests__\/|(^|\/)__fixtures__\/|(^|\/)testing\/|test-setup|test-read-capture/.test(rel)
function sources(dir = SRC, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') sources(full, out); continue }
    if (!/\.(js|jsx|mjs|ts|tsx)$/.test(e.name)) continue
    const rel = 'src/' + path.relative(SRC, full).split(path.sep).join('/')
    if (!isTest(rel)) out.push({ rel, full })
  }
  return out
}
const count = (code, token) => code.split(token).length - 1
/** ONE pass over the tree. `found`: rel -> { token: n } for every non-test source that names a stamp in code (comments
 *  stripped); `hookUsers`: the sources that call useBarSnapshot( in code; `proofCalls` / `attrs`: the same shape for
 *  PROOF_CALLS and VERDICT_ATTRS; `files`: how many were read. */
function scan() {
  const found = {}
  const proofCalls = {}
  const attrs = {}
  const hookUsers = []
  let files = 0
  const tally = (code, tokens) => Object.fromEntries(tokens.map((t) => [t, count(code, t)]).filter(([, n]) => n > 0))
  for (const { rel, full } of sources()) {
    const text = readFileSync(full, 'utf8')
    files += 1
    const names = TOKENS.some((t) => text.includes(t))
    const hooks = text.includes('useBarSnapshot(')
    const calls = PROOF_CALLS.some((t) => text.includes(t))
    const marks = VERDICT_ATTRS.some((t) => text.includes(t))
    if (!names && !hooks && !calls && !marks) continue
    const code = stripComments(text)
    if (hooks && code.includes('useBarSnapshot(')) hookUsers.push(rel)
    const c = tally(code, TOKENS)
    if (Object.keys(c).length) found[rel] = c
    const pc = tally(code, PROOF_CALLS)
    if (Object.keys(pc).length) proofCalls[rel] = pc
    const at = tally(code, VERDICT_ATTRS)
    if (Object.keys(at).length) attrs[rel] = at
  }
  return { found, proofCalls, attrs, hookUsers: hookUsers.sort(), files }
}

// THE STORE (src/data/barStore/**): its own state, never a drawing. What it derives from a stamp and hands a chart is
// `status` (status.js: verified or not) and `developing` (reducer: a bar leaves it when its bucket seals), and both are
// still compared at a show; persist saves and restores them; useBarSnapshot is the comparison itself; adapter builds the
// legacy shape of a pack row. ⛔ prefetch's rules read the store's LIVE entry, and two of them are called by the chart's
// hook while it renders (edgeSettled, devWrittenStale): A7 lists those calls. The rest are the switch's gates, asked before
// a paint.
const STORE_DIR = 'src/data/barStore/'
// THE CHART SIDE: every other reader, with the exact number of reads in code. None draws.
const CHART_SIDE = Object.freeze({
  'src/components/chart/useBarSnapshotBars.js': {
    reads: { verifiedThrough: 1, completeThrough: 1, verified_through: 1, complete_through: 1 },
    does: 'hands the two stamps to the chart as data.verified_through / data.complete_through (the `data` memo), and reads them nowhere else',
  },
  'src/components/StockChart.jsx': {
    reads: { verifiedThrough: 1, verified_through: 2 },
    does: 'data.verified_through into the currentness verdict (barCurrentness): attributes on the wrapper and a timing diagnostic, drawn nowhere (the status pill is not rendered: owner, 2026-11-11)',
  },
  'src/utils/marketSession.js': {
    reads: { verifiedThrough: 10 },
    does: 'the currentness rule itself (intradayBarCurrentness): a function of its arguments, called by the store (status) and by the chart (the verdict above)',
  },
})

// (A8) the files outside the bar store that import its rules (data/barStore/prefetch), as of 2026-12-28. Of the store's
// rules that read the proof on the LIVE entry, the chart's hook takes two (A7); the other four are taken by the switch
// (hooks/useSymbolHandoff) and by no file under components/.
const STORE_RULE_IMPORTERS = Object.freeze([
  'src/components/StockChart.jsx',
  'src/components/chart/ChartSpokenSummary.jsx',
  'src/components/chart/dateWarm.js',
  'src/components/chart/pane/ChartPane.jsx',
  'src/components/chart/ratioSource.js',
  'src/components/chart/shadowWhole.js',
  'src/components/chart/soloTyped.js',
  'src/components/chart/useBarSnapshotBars.js',
  'src/components/chart/useDateWindowWarm.js',
  'src/components/chart/useDoubleBuffer.js',
  'src/components/chart/useRatioPrimary.js',
  'src/components/chart/useSoloSwitch.js',
  'src/hooks/useSymbolHandoff.js',
  'src/pages/breadth/drill/scan/useDayFacts.js',
  'src/pages/charts/ChartsWorkspace.jsx',
  'src/pages/charts/boardPremount.js',
  'src/pages/charts/grid/useDeviceAdmission.js',
])

// (A9, the review of #6688) EVERY import from the bar store by a file under components/: the module, and each name.
// A8 pins who imports the store's rules (prefetch) and the hook's names; a file already on that list could take a NEW
// rule that reads the live proof, or a chart file could import another store module (status.js deriveStatus). A change
// here is not a fault by itself: it asks "does the new name read verifiedThrough / verifiedAt / sealedSpans on the live
// entry, and is it called while a chart renders?" If yes, list its call in A7.
const CHART_STORE_IMPORTS = Object.freeze({
  'src/components/StockChart.jsx': { 'extendedSession': ['sessionClampApplies'], 'index': ['getBarStore'], 'prefetch': ['deepPending as storeDeepPending', 'historyComplete as storeHistoryComplete', 'holdsWholeSeries as storeHoldsWholeSeries', 'lakeForView as storeLakeForView', 'lakePending as storeLakePending', 'lakeUnavailable as storeLakeUnavailable', 'peekBars as storePeekBars', 'settledRows as storeSettledRows', 'viewKeyFor as storeViewKeyFor'], 'windowLookback': ['setChartLookback', 'trimLookback'] },
  'src/components/chart/ChartSpokenSummary.jsx': { 'prefetch': ['peekBars'] },
  'src/components/chart/dateWarm.js': { 'index': ['getBarStore'], 'prefetch': ['viewKeyFor'], 'types': ['isIntradayTf'] },
  'src/components/chart/doubleBuffer.js': { 'types': ['isIntradayTf'] },
  'src/components/chart/legacyLiveWriters.js': { 'seriesDomain': ['seriesIsSigned'] },
  'src/components/chart/paintLog.js': { 'coverRows': ['COVER_ROWS'], 'types': ['normTf'] },
  'src/components/chart/pane/ChartPane.jsx': { 'extendedSession': ['sessionClampApplies'], 'prefetch': ['deepJoinedFor as storeDeepJoined', 'deepPending as storeDeepPending', 'deviceAhead as storeDeviceAhead', 'devicePaints as storeDevicePaints', 'deviceWarm as storeDeviceWarm', 'heldPaints as storeHeldPaints', 'heldRows as storeHeldRows', 'lakeJoined as storeLakeJoined', 'prepareTypedDaily as storePrepareTypedDaily', 'tailAhead as storeTailAhead', 'warmTypedCandidates as storeWarmTypedCandidates', 'warmTypedSymbol as storeWarmTypedSymbol'] },
  'src/components/chart/pane/useCellChart.js': { 'extendedSession': ['sessionClampApplies'] },
  'src/components/chart/proof/LibraryEntryProof.jsx': { 'barsUrl': ['barsUrlOf'] },
  'src/components/chart/ratioSource.js': { 'index': ['getBarStore'], 'prefetch': ['prepareDailyForDisplay', 'prepareForDisplay'] },
  'src/components/chart/shadowWhole.js': { 'prefetch': ['deepPending', 'deepUnavailable', 'heldRows', 'lakePending'] },
  'src/components/chart/soloTyped.js': { 'prefetch': ['deepJoinedFor', 'deepPending', 'heldPaints', 'heldRows', 'lakeJoined', 'prepareTypedDaily', 'warmTypedSymbol'] },
  'src/components/chart/useBarSnapshotBars.js': { 'adapter': ['legacyBars', 'legacyDevelopingOf', 'newestBarIsFormingOf', 'newestBarUnconfirmedOf'], 'coverRows': ['WINDOW_ROWS_STEP', 'windowDrawnRows', 'windowReadRows'], 'historyFeed': ['windowHeldPastEnd'], 'index': ['getBarStore'], 'network': ['ERROR_RETRY_MAX_MS', 'ERROR_RETRY_MS'], 'prefetch': ['LAKE_JOIN_WAIT_MS', 'devWrittenStale', 'deviceRefusalOf', 'deviceTrailOf', 'deviceVerdict', 'deviceWarm', 'edgeSettled', 'heldRows', 'lakeForView', 'prefetch as storePrefetch', 'tailWarmed', 'viewKeyFor'], 'types': ['PERIOD_SEC', 'STATUS', 'dateLabelToUnix', 'isDateTf', 'keyOf', 'parseKey'], 'useBarSnapshot': ['sameShownFields', 'useBarSnapshot'], 'windowLookback': ['NO_TRIM', 'drawnWithLookback'] },
  'src/components/chart/useDateWindowWarm.js': { 'prefetch': ['prefetchViewWindow'] },
  'src/components/chart/useDoubleBuffer.js': { 'adapter': ['legacyBars'], 'index': ['getBarStore'], 'prefetch': ['deviceHold', 'heldRows', 'historyComplete', 'savedHold'], 'types': ['keyOf'] },
  'src/components/chart/useLegacyChartBars.js': { 'network': ['barsHistoryUrl'], 'seriesDomain': ['seriesIsSigned'] },
  'src/components/chart/useNeighborFrames.js': { 'adapter': ['legacyBars', 'newestBarIsFormingOf', 'newestBarUnconfirmedOf'], 'index': ['getBarStore'], 'types': ['STATUS'] },
  'src/components/chart/useRatioPrimary.js': { 'index': ['getBarStore'], 'prefetch': ['prefetchAllTimeframes'] },
  'src/components/chart/useSoloSwitch.js': { 'prefetch': ['deviceWarm', 'prepareTypedDaily', 'warmTypedCandidates', 'warmTypedSymbol'] },
  'src/components/chart/viewWindow.js': { 'types': ['dateLabelToUnix', 'isDateTf'] },
})

describe('every reader of an answer stamp', () => {
  const { found, proofCalls, attrs, hookUsers, files } = scan()

  it('A4 the readers are the store and the listed chart-side files, read for read', () => {
    expect(files, 'NON-VACUITY: the scan read the tree').toBeGreaterThan(1000)
    expect(Object.keys(found).length).toBeGreaterThan(5)
    expect(found['src/data/barStore/reducer.js'], 'NON-VACUITY: the reducer sets them').toBeTruthy()
    expect(stripComments('a // verifiedThrough\nb /* completeThrough */ c'), 'NON-VACUITY: comments are stripped').toBe('a \nb  c')
    const outside = Object.keys(found).filter((rel) => !rel.startsWith(STORE_DIR)).sort()
    expect(outside, 'a file outside the bar store reads an answer stamp: list it in CHART_SIDE with what it does; if it DRAWS from it, take the stamp out of useBarSnapshot ANSWER_STAMP_FIELDS')
      .toEqual(Object.keys(CHART_SIDE).sort())
    for (const rel of outside) {
      expect(found[rel], `${rel}: a read of an answer stamp was added or removed (${CHART_SIDE[rel].does}). Say what the new read does; a read that draws un-releases the stamp`)
        .toEqual(CHART_SIDE[rel].reads)
    }
  })

  it('A5 the chart chain: one hook takes the snapshot, the stamps go on as data.*, the verdict is drawn nowhere', () => {
    // ONE hook subscribes a chart to a bar snapshot
    expect(hookUsers, 'another component reads a bar snapshot: its reads of the stamps are not in this rail').toEqual(
      ['src/components/chart/useBarSnapshotBars.js', 'src/data/barStore/useBarSnapshot.js'])
    // the hook: the stamps are read off the snapshot only to be handed on
    const hook = stripComments(readFileSync(path.join(SRC, 'components/chart/useBarSnapshotBars.js'), 'utf8'))
    expect(hook.match(/verified_through: _foreignVerdict \? null : \(snap\.verifiedThrough \?\? null\),/g), 'the hand-off of verifiedThrough moved').toHaveLength(1)
    expect(hook.match(/complete_through: snap\.completeThrough \?\? null,/g), 'the hand-off of completeThrough moved').toHaveLength(1)
    // the chart: data.verified_through feeds the currentness verdict, in one place; data.complete_through feeds nothing
    const chart = stripComments(readFileSync(path.join(SRC, 'components/StockChart.jsx'), 'utf8'))
    expect(chart.match(/verifiedThrough: \(_respForSym && typeof data\?\.verified_through === 'number'\) \? data\.verified_through : null,/g),
      'the one read of data.verified_through moved').toHaveLength(1)
    expect(count(chart, 'complete_through'), 'the chart reads data.complete_through now: does it draw?').toBe(0)
    // ...and the verdict goes to: the settled flag (a timing diagnostic), the badge state and two attributes. Nothing else.
    const uses = (re) => (chart.match(re) || []).length
    expect(uses(/\bbarCurrentness\b/g), 'a new consumer of the currentness verdict: if it draws, verifiedThrough is no stamp').toBe(5)
    expect(uses(/const barsSettled = barCurrentness == null \|\| isCurrentnessSettled\(barCurrentness\)/g)).toBe(1)
    expect(uses(/const liveBadge = liveBadgeState\(feed\.state, barCurrentness\)/g)).toBe(1)
    expect(uses(/data-bar-currentness=\{barCurrentness \?\? undefined\}/g)).toBe(1)
    expect(uses(/\bliveBadge\b/g), 'a new consumer of the badge state').toBe(2)
    expect(uses(/data-live-badge=\{liveBadge\}/g)).toBe(1)
    expect(uses(/\bbarsSettled\b/g), 'a new consumer of the settled flag').toBe(3)
    // no stylesheet draws from the two attributes
    const css = []
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f) } else if (/\.css$/.test(e.name)) { const t = readFileSync(f, 'utf8'); if (t.includes('data-bar-currentness') || t.includes('data-live-badge')) css.push(path.relative(SRC, f)) } } }
    walk(SRC)
    expect(css, 'a stylesheet styles the currentness attributes: the verdict is drawn').toEqual([])
    // ...and no source reads them back: the chart writes each once, nothing else names them in code (with the late
    // catch-up on they are up to its delay behind after such a swap: a reader in the page would act on an old verdict;
    // tools/intraday_currentness_harness.py reads them from outside and must not right after a press)
    expect(attrs, 'a source names a currentness attribute in code: if it READS it, it acts on a verdict a late catch-up has not refreshed')
      .toEqual({ 'src/components/StockChart.jsx': { 'data-bar-currentness': 1, 'data-live-badge': 1 } })
  })

  // The hook also reads, beside the snapshot, whether THIS LIFE of the key has answered (`_answered`, `_answeredAt`,
  // `_sessAnswered`: store.network.answered / answeredAt / answeredIn, read as it renders). No comparison holds them: they
  // move when the chart next renders, at a late catch-up as at one made in the press. That changes nothing on screen
  // because only the timeframe-press and session-press HOLDS read them (and the empty-answer note, which needs a key with
  // no bar): a chart in such a hold shows another frame, has drawn nothing of this key, and so proved no flip to defer.
  it('A6 the answered values read beside the snapshot: only the switch holds and the empty-answer note read them', () => {
    const hook = stripComments(readFileSync(path.join(SRC, 'components/chart/useBarSnapshotBars.js'), 'utf8'))
    const uses = (name) => (hook.match(new RegExp(`(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`, 'g')) || []).length
    const has = (line) => hook.includes(line)
    const WHY = 'a new reader of an answered value: if it changes what a chart that has DRAWN its key shows, a late catch-up stages it'
    // _answered: its own read; the empty answer; the rows-answered flag; a hold's diagnostic; the timeframe press's edge wait
    expect(uses('_answered'), WHY).toBe(5)
    expect(has('const _answeredEmpty = _answered && !!snap && !(snap.bars?.length) && !snap.developing && !snap.error')).toBe(true)
    expect(has("const _answeredRows = _answered && snap?.error !== 'warming'")).toBe(true)
    expect(has('const _edgeWait = _isTfSwitch && !!snap && !_answered && _edgeProvisional')).toBe(true)
    expect(has("_answered ? 'answered' : 'unanswered'")).toBe(true)
    // _answeredEmpty: the empty hold's end, and the empty-window note of a press from another timeframe
    expect(uses('_answeredEmpty'), WHY).toBe(3)
    expect(has("const _settledEmpty = snap?.error === 'no_data' || status === STATUS.UNAVAILABLE || _answeredEmpty")).toBe(true)
    expect(has("const _emptyWindowNote = _fromOtherTf && _answeredEmpty && snap?.error !== 'no_data'")).toBe(true)
    expect(uses('_settledEmpty'), WHY).toBe(2)
    expect(has('&& (!(Array.isArray(chosen) && chosen.length > 0) || _behindForming || _viewShort) && !_settledEmpty')).toBe(true)
    // _answeredRows and _answeredAt: the kept-copy hold of a press from another timeframe
    expect(uses('_answeredRows'), WHY).toBe(4)
    expect(uses('_answeredAt'), WHY).toBe(3)
    expect(has('const _behindForming = _fromOtherTf && isIntraday && !_isCustomTf && !!snap && (() => {')).toBe(true)
    expect(has('const _keptHold = _emptyHold && _behindForming && _answeredRows')).toBe(true)
    expect(has('const _behindExpired = _behindForming && !_answeredRows && _emptySwitchRef.current.key === key && _emptySwitchRef.current.done')).toBe(true)
    // _sessAnswered: the session press's hold and its foreign-verdict mark (set only under that press)
    expect(uses('_sessAnswered'), WHY).toBe(4)
    expect(has('const _sessBehind = _sessSwitch && !_sessAnswered && (() => {')).toBe(true)
    expect(has('if (_sessSwitch && !_sessAnswered) _foreignRef.current = `${key}|${_session}`')).toBe(true)
  })

  it('A7 the proof read on the live entry: every chart-side call, and what keeps it from a chart that drew an answered key', () => {
    const WHY = 'a new chart-side read of the store proof (the live verifiedThrough / verifiedAt, or a snapshot sealedSpans): if a chart that DREW an answered key can reach it, a released stamp changes what it draws'
    // only the chart's hook calls them outside the store
    const outside = Object.fromEntries(Object.entries(proofCalls).filter(([rel]) => !rel.startsWith(STORE_DIR)))
    expect(outside, WHY).toEqual({ 'src/components/chart/useBarSnapshotBars.js': { 'edgeSettled(': 6, 'devWrittenStale(': 1 } })
    expect(proofCalls['src/data/barStore/prefetch.js'], 'NON-VACUITY: the scan sees the definitions').toBeTruthy()
    const hook = stripComments(readFileSync(path.join(SRC, 'components/chart/useBarSnapshotBars.js'), 'utf8'))
    const uses = (name) => (hook.match(new RegExp(`(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`, 'g')) || []).length
    const one = (line, what) => expect(count(hook, line), `${what}: this line moved or changed. ${WHY}`).toBe(1)
    // ── (1) WHICH ROWS: a provisional copy is painted whole only with the proof. Provisional needs restSeen false:
    one("else if (status === STATUS.PROVISIONAL) chosen = (!_hasOverride && !replayCutoff && !!key && edgeSettled(key, { showExtended }) === 'closed') ? all : _staleContext", 'the rows of a provisional copy')
    const status = stripComments(readFileSync(path.join(SRC, 'data/barStore/status.js'), 'utf8'))
    expect(count(status, 'STATUS.PROVISIONAL'), 'status.js names provisional somewhere new: does a snapshot WITH a server answer reach it?').toBe(2)
    expect((status.match(/if \(!s\.restSeen\) return [^\n]*STATUS\.PROVISIONAL/g) || []).length,
      'a provisional status is no longer only a copy with no server answer: the stamps are released between two answered snapshots on that ground').toBe(2)
    // (the second review of #6671, E4) ...and so does the hook's OWN provisional: a copy with bars missing around the
    // regular session in a view that draws them (`_extGap`) is called provisional here, and that needs a local-only copy
    one('const _extGap = showExtended && _localOnly && snap.extGapFrom != null && snap.deviceRows !== true && PAINTS.has(snap.status)', 'the hook own provisional (it must stay a local-only copy)')
    one('const status = _extGap ? STATUS.PROVISIONAL : snap?.status ?? STATUS.EMPTY', 'the status the hook draws from')
    expect(count(hook, 'STATUS.PROVISIONAL'), 'the hook names provisional somewhere new: what makes it so, and does a snapshot WITH a server answer reach it?').toBe(4)
    one('const _staleSrc = (isIntraday && !_isCustomTf && status === STATUS.PROVISIONAL && all?.length) ? all : null', 'the stale context source')
    one('() => ((_isCustomTf && all?.length && status !== STATUS.PROVISIONAL) ? deriveCustomTf(all, _customSpec) : null),', 'the custom timeframe rows')
    // ── (2) THE LOCAL LAYER'S TAIL: asked only of a copy with no server answer
    one('const _localOnly = !!snap && !snap.restSeen', 'what a local-only copy is')
    one('const _localLayer = !!chosen && isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff && _localOnly', 'the local layer')
    one('if (!_localLayer) return true', 'the tail rule runs for the local layer only')
    one("if (forming == null) return snap?.deviceRows === true || (!!key && edgeSettled(key, { showExtended }) === 'closed')", 'the local tail out of session')
    expect(uses('_localTailComplete'), WHY).toBe(2)
    // ── (3) THE TIMEFRAME PRESS'S EDGE HOLD (`_isTfSwitch`: another timeframe of the symbol is on this chart's screen)
    expect(uses('_offHoursUnproven'), WHY).toBe(2)
    one(': (chosen == null || (snap.restSeen && status !== STATUS.CURRENT && status !== STATUS.CONTEXT))) || _offHoursUnproven)', 'the edge verdict')
    expect(uses('_edgeProvisional'), WHY).toBe(2)
    one('const _edgeWait = _isTfSwitch && !!snap && !_answered && _edgeProvisional', 'the edge wait')
    one('const _edgeProof = _edgeWait && !!key ? edgeSettled(key, { showExtended }) : null', 'the edge proof')
    // ── (4) THE KEPT-COPY HOLD of a press from another timeframe (`_fromOtherTf`)
    expect(uses('_behindUnanswered'), WHY).toBe(2)
    one('unanswered: () => _behindUnanswered(snap, tail, f) })', 'the one caller of the unanswered rule')
    one("if (f == null && snap.deviceRows !== true && !(key && edgeSettled(key, { showExtended }) === 'closed')) return true", 'the unanswered copy out of session')
    one('return f != null && !!snap.developing && snap.developing.t >= f && devWrittenStale(snap.developing, snap, serverNow())', 'the forming bar written long ago')
    one('const _behindForming = _fromOtherTf && isIntraday && !_isCustomTf && !!snap && (() => {', 'the kept-copy hold')
    // ...and its end past the bound, the one read of a snapshot's sealedSpans
    expect(count(hook, 'heldRowsWhole('), WHY).toBe(2)   // its definition and one call
    expect(uses('sealedSpans'), WHY).toBe(2)
    one('const _gappedExpired = _behindExpired && !heldRowsWhole(chosen, resolvedTf, _viewNeedRows, snap)', 'the whole-rows check')
    one('const _behindExpired = _behindForming && !_answeredRows && _emptySwitchRef.current.key === key && _emptySwitchRef.current.done', 'the expired hold')
    // (E4) the three gates themselves, as written: each says another frame of the symbol is on this chart's screen
    one('const _isTfSwitch = isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff', 'the timeframe press gate')
    one("&& !!_onScr && _onScr.sym === sym && _onScr.ext === showExtended && _onScr.tf !== resolvedTf", 'the timeframe press gate (the frame on screen)')
    one('const _fromOtherTf = !_hasOverride && !replayCutoff && !!key', 'the press-from-another-timeframe gate')
    one('const _sessSwitch = isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff && !!key && !!snap', 'the session press gate')
    one("&& !!_onScr && _onScr.sym === sym && String(_onScr.tf) === String(resolvedTf) && !!_onScr.ext !== !!showExtended", 'the session press gate (the frame on screen)')
    // ── (5) THE SESSION PRESS'S HOLD (`_sessSwitch`: the same symbol and timeframe on screen in the other session)
    one('const _sessBehind = _sessSwitch && !_sessAnswered && (() => {', 'the session hold')
    one("return snap.deviceRows !== true && edgeSettled(key, { showExtended }) !== 'closed'", 'the session hold out of session')
  })

  // (the second review of #6671, E4) A7 names two of the store's rules. A chart file that started calling a THIRD rule that
  // reads the proof (prefetch onlyNewestUnproven, newestBarWhy, peekDisplayable, provenThroughClose, or a new one) would
  // pass it. So: which files outside the store import the store's rules at all, and exactly what the chart's hook imports.
  it('A8 who imports the store rules: the files outside the store, and the names the chart hook takes', () => {
    const importers = []
    const names = {}
    const FROM = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*data\/barStore\/prefetch['"]/g
    for (const { rel, full } of sources()) {
      if (rel.startsWith(STORE_DIR)) continue
      const text = readFileSync(full, 'utf8')
      if (!text.includes('barStore/prefetch')) continue
      const code = stripComments(text)
      const found = [...code.matchAll(FROM)].flatMap((m) => m[1].split(',').map((x) => x.trim()).filter(Boolean))
      // (a named import, any other static import, or a dynamic one)
      if (found.length || /(?:from\s*|import\(\s*)['"][^'"]*data\/barStore\/prefetch['"]/.test(code)) { importers.push(rel); names[rel] = found.sort() }
    }
    const WHY = 'a file outside the bar store imports its rules, or no longer does. A rule that reads the live proof (verifiedThrough, verifiedAt) and is called by a chart while it renders can change what a chart that DREW an answered key shows: list the call in A7'
    expect(importers.sort(), WHY).toEqual(STORE_RULE_IMPORTERS)
    // the chart's one hook: every name it takes from the store's rules
    expect(names['src/components/chart/useBarSnapshotBars.js'], `the chart hook takes another store rule. ${WHY}`).toEqual(
      ['LAKE_JOIN_WAIT_MS', 'devWrittenStale', 'deviceRefusalOf', 'deviceTrailOf', 'deviceVerdict', 'deviceWarm', 'edgeSettled', 'heldRows', 'lakeForView', 'prefetch as storePrefetch', 'tailWarmed', 'viewKeyFor'])
    // the four rules that read the proof on the live entry and are NOT in A7: no chart file takes them
    const PROOF_RULES = ['onlyNewestUnproven', 'newestBarWhy', 'peekDisplayable', 'provenThroughClose']
    const CHART_FILES = (rel) => rel.startsWith('src/components/')
    for (const [rel, got] of Object.entries(names)) {
      if (!CHART_FILES(rel)) continue
      for (const r of PROOF_RULES) expect(got.some((n) => n === r || n.startsWith(`${r} as `)), `${rel} imports ${r}, a store rule that reads the live proof: is it called while a chart renders? ${WHY}`).toBe(false)
    }
    // ...and heldRowsWhole (the one reader of a snapshot's sealedSpans) is called by the hook alone
    const callers = sources().filter(({ rel, full }) => !rel.startsWith(STORE_DIR) && readFileSync(full, 'utf8').includes('heldRowsWhole(') && count(stripComments(readFileSync(full, 'utf8')), 'heldRowsWhole(') > 0).map(({ rel }) => rel)
    expect(callers, 'heldRowsWhole is called from another file: A7 counts its calls in the hook alone').toEqual(['src/components/chart/useBarSnapshotBars.js'])
  })

  it('A9 every import from the bar store by a file under components/, module by module and name by name', () => {
    const IMP = /import\s*(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"][^'"]*data\/barStore(?:\/([A-Za-z0-9_.\/-]+))?['"]/g
    const ANY = /(?:from\s*|import\(\s*)['"][^'"]*data\/barStore[^'"]*['"]/g
    const found = {}
    for (const { rel, full } of sources()) {
      if (!rel.startsWith('src/components/')) continue
      const text = readFileSync(full, 'utf8')
      if (!text.includes('data/barStore')) continue
      const code = stripComments(text)
      const mods = {}
      let n = 0
      for (const m of code.matchAll(IMP)) {
        n += 1
        const mod = m[3] || 'index'
        const names = (m[2] || '').split(',').map((x) => x.trim()).filter(Boolean)
        if (m[1]) names.unshift(`default as ${m[1]}`)
        mods[mod] = [...(mods[mod] || []), ...names]
      }
      expect((code.match(ANY) || []).length, `${rel} imports from the bar store in a form this test does not read (a namespace import, a dynamic import): the names it takes are not pinned`).toBe(n)
      if (n) found[rel] = Object.fromEntries(Object.entries(mods).map(([k, v]) => [k, v.sort()]))
    }
    const WHY = 'a file under components/ takes another name from the bar store, or drops one. If the new name reads the proof on the live entry (verifiedThrough, verifiedAt) or a snapshot sealedSpans and is called while a chart renders, a released stamp can change what a chart that drew an answered key shows: list the call in A7'
    expect(Object.keys(found).sort(), WHY).toEqual(Object.keys(CHART_STORE_IMPORTS).sort())
    for (const rel of Object.keys(CHART_STORE_IMPORTS)) expect(found[rel], `${rel}: ${WHY}`).toEqual(CHART_STORE_IMPORTS[rel])
    // the hook takes the store's rules by name: the facade object it also imports (`storePrefetch`) is called, never
    // reached into (`storePrefetch.<rule>(` would be a rule this rail cannot name)
    const hook = stripComments(readFileSync(path.join(SRC, 'components/chart/useBarSnapshotBars.js'), 'utf8'))
    expect(count(hook, 'storePrefetch.'), 'the hook reaches into the store facade: which rule, and does it read the live proof?').toBe(0)
    expect(count(hook, 'storePrefetch'), 'the facade is used somewhere new').toBe(2)
    // no chart file takes the status rule itself
    for (const [rel, mods] of Object.entries(found)) expect(Object.keys(mods), `${rel} imports the store status module: deriveStatus reads the proof`).not.toContain('status')
  })
})
