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
    const drawn = snap({ verifiedThrough: 101, restSeen: false })
    __setPressLateCatchUpForTests(false)
    expect(sameShownFields(a, stamped), 'off: a stamp is a difference, as before').toBe(false)
    expect(shownFieldMoved(a, stamped)).toBe('verifiedThrough')
    expect(shownFieldMoved(a, snap({ completeThrough: 91 }))).toBe('completeThrough')
    __setPressLateCatchUpForTests(true)
    expect(sameShownFields(a, stamped), 'on: only a stamp moved').toBe(true)
    expect(shownFieldMoved(a, stamped)).toBe(null)
    expect(sameShownFields(a, drawn), 'on: a drawn field moved with the stamp').toBe(false)
    expect(shownFieldMoved(a, drawn)).toBe('restSeen')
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
 *  stripped); `hookUsers`: the sources that call useBarSnapshot( in code; `files`: how many were read. */
function scan() {
  const found = {}
  const hookUsers = []
  let files = 0
  for (const { rel, full } of sources()) {
    const text = readFileSync(full, 'utf8')
    files += 1
    const names = TOKENS.some((t) => text.includes(t))
    const hooks = text.includes('useBarSnapshot(')
    if (!names && !hooks) continue
    const code = stripComments(text)
    if (hooks && code.includes('useBarSnapshot(')) hookUsers.push(rel)
    const c = Object.fromEntries(TOKENS.map((t) => [t, count(code, t)]).filter(([, n]) => n > 0))
    if (Object.keys(c).length) found[rel] = c
  }
  return { found, hookUsers: hookUsers.sort(), files }
}

// THE STORE (src/data/barStore/**): its own state, never a drawing. What it derives from a stamp and hands a chart is
// `status` (status.js: verified or not) and `developing` (reducer: a bar leaves it when its bucket seals), and both are
// still compared at a show; prefetch's rules read the store's entry before a paint (the switch's gates), never a snapshot a
// chart already shows; persist saves and restores them; useBarSnapshot is the comparison itself; adapter builds the legacy
// shape of a pack row.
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

describe('every reader of an answer stamp', () => {
  const { found, hookUsers, files } = scan()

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
})
