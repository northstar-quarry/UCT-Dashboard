// ⭐⭐ ENGINE 102 (coverage item 5, part 2) — A POLYLINE TRADINGVIEW DRAWS IS GRADED FIELD BY FIELD, AND THE RUN'S MATCHES.
//
// `vendorHarness.polylineGap.test.js` (part 1) made a captured polyline a DIVERGE whenever our side draws none. The run
// now draws polylines (`runtime/objectStore.js`), so a side that COUNTS its polylines is graded: v1 on the count
// (`compare.mjs::gradeObjects`, family `polylines`), v2 field by field (`OBJECTS_V2_FIELDS.polylines`,
// `objectRecords.js::pointsRow`): every point's x on the window's bar (U13), every point's y under the capture's
// tolerance, `crv` / `cls` / `w` / `st`, and the two colours (an index into a palette the capture does not hold is
// `undecoded`, named, never graded).
//
// The witnesses are tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json, run here on the capture's own 300 bars
// (a bars-only our side: the run's live set, its x frame at window start 0). Their x tables are model bar indices
// (0..299 the loaded bars; -2000000 TradingView's off-chart timepoint).
//
// MUTANTS (each proved red when written):
//   · `pointsRow` comparing only the point COUNT                      → the shifted-x and moved-y cases MATCH
//   · `pointsRow` without the off-chart clause                       → the zigzag-with-prehistory case is not MATCH
//   · `OBJECTS_V2_FIELDS.polylines` without `closed` / `curved`       → the flipped-flag cases MATCH
//   · `polylineGap` ignoring our side's count                          → GAPS is DIVERGE again
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../../runtime/lowerIr.js'
import { execute } from '../../runtime/vm.js'
import { pairRecords } from './objectRecords'
import { compareObjects, compareObjectsV2 } from '../../../../../../../tools/vendor_harness/compare.mjs'

const ROOT = path.resolve(__dirname, '../../../../../../..')
const W = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json'), 'utf8'))
const ROWS = W.bars.rows
const BARS = ROWS.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))

/** The run's live set on the capture's bars (optionally with `pre` bars of prehistory before them). */
function ourLive(id, pre = []) {
  const bars = [...pre, ...BARS]
  const built = buildRuntimeIr(fs.readFileSync(path.join(ROOT, W.scripts[id].source), 'utf8'),
    { bars, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard} — ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  return { live: res.objects.finish().live, bars, windowStart: pre.length }
}

/** A v1-shaped capture of one witness: its polyline records and its x table. */
function captureOf(id, polylines = W.scripts[id].polylines) {
  const s = W.scripts[id]
  const xIndex = { found: true, indexes: s.xIndex, times: s.xIndex.map((i) => (i >= 0 && i < ROWS.length ? ROWS[i][0] : null)),
    modelBars: { contiguous: true, first: 0, count: ROWS.length } }
  // the capture's palette is not in the witness file: an indexed colour reads undecoded, never as a packed colour
  return { objects: { records: { polylines }, counts: { ...s.counts, polylines: polylines.length }, xIndex, unreadable: [] },
    bars: W.bars, study: { palettes: { palette_common: { colors: {} } } } }
}

function grade(capture, run, edit = (x) => x) {
  const live = run.live.map((o) => (o.family === 'polyline' ? edit(structuredClone(o)) : o))
  const objects = { drawsObjects: true, ok: true, held: live, pineVersion: 5,
    xFrame: { bars: run.bars, windowStart: run.windowStart, windowBars: BARS.length, tf: 'D' },
    counts: { lines: 0, labels: 0, boxes: 0, tables: 0, tableCells: 0, polylines: live.filter((o) => o.family === 'polyline').length },
    texts: { labels: [], boxes: [], tableCells: [] } }
  const v1 = compareObjects(capture.objects, objects)
  const v2 = compareObjectsV2(v1, pairRecords(capture, objects))
  return { v1, v2, row: v2.families.find((f) => f.family === 'polylines') }
}

describe('engine 102 — polylines graded field by field', () => {
  const gaps = ourLive('vw-polyline-gaps-probe')

  it('GAPS: the run\'s polyline MATCHes TradingView\'s, x included (this was part 1\'s DIVERGE)', () => {
    const g = grade(captureOf('vw-polyline-gaps-probe'), gaps)
    expect(g.v1.verdict).toBe('MATCH')
    expect(g.v2.verdict).toBe('MATCH')
    expect(g.row).toMatchObject({ paired: 1, differing: 0, x: { graded: 1, differing: 0, missing: 0 } })
    expect(g.row.byField['points.y']).toEqual({ agree: 1, differ: 0, notGraded: 0 })
    // c = 0 is a palette index the witness does not hold: named, not graded
    expect(g.row.undecoded).toEqual({ 'line_color=0': 1 })
  })

  it.each([
    ['a point one bar to the left', (o) => { o.props.points[0].x -= 1; return o }, 'points.x'],
    ['a point moved in price', (o) => { o.props.points[1].y += 0.5; return o }, 'points.y'],
    ['a point dropped', (o) => { o.props.points.pop(); return o }, 'points.x'],
    ['closed where TradingView\'s is open', (o) => { o.props.closed = true; return o }, 'closed'],
    ['curved where TradingView\'s is straight', (o) => { o.props.curved = true; return o }, 'curved'],
    ['width 2 where TradingView\'s is 1', (o) => { o.props.line_width = 2; return o }, 'line_width'],
  ])('⛔ %s is a DIVERGE that names the field', (_why, edit, field) => {
    const g = grade(captureOf('vw-polyline-gaps-probe'), gaps, edit)
    expect(g.v2.verdict).toBe('DIVERGE')
    expect(g.row.first.field).toBe(field)
  })

  it('⛔ a polyline TradingView holds and the run does not is a count DIVERGE (v1)', () => {
    const extra = [...W.scripts['vw-polyline-gaps-probe'].polylines, { ...W.scripts['vw-polyline-gaps-probe'].polylines[0], id: 2 }]
    const g = grade(captureOf('vw-polyline-gaps-probe', extra), gaps)
    expect(g.v1.verdict).toBe('DIVERGE')
  })

  it('a capture taken before polylines were recorded leaves ours ungraded, by name: neither a difference nor a MATCH', () => {
    const old = captureOf('vw-polyline-gaps-probe', [])
    delete old.objects.records.polylines
    delete old.objects.counts.polylines
    const g = grade(old, gaps)
    expect(g.v2.verdict).toBe('INCONCLUSIVE')
    expect(g.v2.reason).toMatch(/taken before polylines were recorded/)
    // one that counted none is a difference still
    expect(grade(captureOf('vw-polyline-gaps-probe', []), gaps).v1.verdict).toBe('DIVERGE')
  })

  it('ZIGZAG on the window alone: 39 of TradingView\'s 40 points; the 40th is a pivot left of the window, so not a MATCH', () => {
    const run = ourLive('vw-zigzag-polyline')
    const g = grade(captureOf('vw-zigzag-polyline'), run)
    expect(g.v2.verdict).toBe('DIVERGE')
    expect(g.row.first).toMatchObject({ field: 'points.x', vendor: '40 points', ours: '39 points' })
    // the 39 the window holds are TradingView's last 39, point for point
    const s = W.scripts['vw-zigzag-polyline']
    const vendor = s.polylines[0].points.map((p) => ({ x: s.xIndex[p.x], y: p.y }))
    expect(run.live.find((o) => o.family === 'polyline').props.points).toEqual(vendor.slice(1))
  })

  it('ZIGZAG with prehistory: a run whose first point is BEFORE the window agrees with TradingView\'s off-chart point', () => {
    // the window's own first bars, shifted 40 bars earlier, stand in for history before it: the pivot found there is
    // left of the window on our side, as TradingView's first point is on its side; every other point is the window's
    const run = ourLive('vw-zigzag-polyline')
    const pl = run.live.find((o) => o.family === 'polyline')
    const withPre = structuredClone(pl)
    withPre.props.points = [{ x: -3, y: W.scripts['vw-zigzag-polyline'].polylines[0].points[0].y }, ...pl.props.points]
    const g = grade(captureOf('vw-zigzag-polyline'), { ...run, live: [withPre] })
    expect(g.row.byField['points.x']).toEqual({ agree: 1, differ: 0, notGraded: 0 })
    expect(g.row.byField['points.y']).toEqual({ agree: 1, differ: 0, notGraded: 0 })
  })

  it('⛔ CONTROL: an off-chart vendor point never agrees with one of ours ON the window', () => {
    const run = ourLive('vw-zigzag-polyline')
    const pl = run.live.find((o) => o.family === 'polyline')
    const onWindow = structuredClone(pl)
    onWindow.props.points = [{ x: 3, y: W.scripts['vw-zigzag-polyline'].polylines[0].points[0].y }, ...pl.props.points]
    const g = grade(captureOf('vw-zigzag-polyline'), { ...run, live: [onWindow] })
    expect(g.row.byField['points.x'].agree).toBe(0)
  })
})
