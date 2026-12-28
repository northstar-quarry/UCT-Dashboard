// THE OFFLINE RECLASSIFIER (rig design 7, 2026-12-27): design-6 rows read the design-7 way. READ ONLY: it prints, it writes nothing
// and changes no verdict (verdict.py reads the `staged` each row was written with).
//
//   node reclassify.mjs <cloud-ab run folder or its pairs folder> [...more]   (one line per folder and side, then the totals)
//   node reclassify.mjs --self-check
//
// Design 6 took a change of the store's row count under the OLD view as a range press's first paint (page-probe viewThere): an
// Origin press pending on a 60m pane while its ~50,000 history rows arrive was based on the old view and its real move, 100-1,900 ms
// later, scored "view moved" (or "filled" / "bars shifted", the old view against the new one). Only rows that FAILED carry their paint
// log (sweep.mjs keeps `trace` {first, log, snaps} on a failed row), so every staged chart can be read again; a passing row needs
// none (design 7 can only clear a staged chart or re-time one, never stage a clean one: see below).
//
// WHAT IS EXACT AND WHAT IS NOT. The view each frame read is in the trace, the view BEFORE the press is not (the probe's `before` is not
// written into a row). An Origin press frames the series' oldest bars: its view's right end lies far left of the newest bar (tr < 0)
// unless every bar fits; every other view of the pane is right-anchored. So on an Origin row whose earliest read view is right-anchored
// and a later one is not, the right-anchored reads are the press still pending (design 7 would not have painted there): its first
// paint is the first read at the origin. Then
//   * the views after it are held against it (lib.mjs stagedOf, design 7's own rule, on the re-based trace);
//   * the base snapshot is the first one taken at or after it. When that is the row's own base (the move came before the delayed
//     first-frame read: the "origin -> right edge" rows), every snapshot fact is exact. Otherwise the candle-level facts (changed,
//     inserted, removed, volume, gone) were counted against the old view and are DROPPED; the bars in view (visN), the rows and the
//     first / last bar in view are compared with the new base instead (`approx`);
//   * its `ms` grows by at least the time of the last pending read (a lower bound: the move fell between two reads).
// Any other row keeps its trace and is read by design 7's lib (viewSteps: the views in the order they were read). That changes the
// order a "view moved" reason names, never whether a chart is staged. Other ranges are never re-based: their target view is not
// known from the trace. A real reversal (at the origin, then back at the right edge) stays staged: the pending prefix is only ever
// the reads BEFORE the first origin read.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'
import { stagedOf, viewSteps } from './lib.mjs'

const GOAL_MS = 60
/** a view whose right end is at or right of the newest bar (every view but an Origin frame of a long series) */
export const rightAnchored = (s) => s && s.tr != null && s.tr > -3
/**
 * One chart of a design-6 row read the design-7 way. row: {trigger, range, ms}; c: the chart, its `trace` {first, log, snaps}.
 * {staged: [reasons], was: [reasons], rebased: bool, approx: bool, unread: bool, msMin: lower bound of design 7's ms or null}
 */
export function reclassify(row, c) {
  const t = c.trace, was = c.staged || []
  if (!t || !t.first) return { staged: was, was, rebased: false, approx: false, unread: !was.length ? false : true, msMin: null }
  const steps = viewSteps(t)
  let k = -1
  if (row.trigger === 'range' && row.range === 'Origin' && rightAnchored(steps[0])) k = steps.findIndex((s) => s.fr != null && !rightAnchored(s))
  if (k <= 0) {
    const sg = stagedOf(t, { target: row.sym || null })
    return { staged: sg.read ? sg.staged : was, was, rebased: false, approx: false, unread: !sg.read, msMin: null }
  }
  const T = steps[k].at, snaps = (t.snaps || []).filter((s) => !s.err)
  const bi = snaps.findIndex((s) => s.at >= T)
  const msMin = row.ms == null ? null : row.ms + steps[k - 1].at
  // (no snapshot after the move to compare with: unread, kept as it was written)
  if (bi < 0 || bi === snaps.length - 1) return { staged: was, was, rebased: true, approx: true, unread: true, msMin }
  const exact = bi === 0
  const base = snaps[bi]
  const later = snaps.slice(bi + 1).map((s) => exact ? s : {
    label: s.label, at: s.at, rows: s.rows, visN: s.visN, from: s.from, to: s.to, app: 0,
    // the first / last bar in view moved against the new base: an older bar in, a bar off the left or off the right
    shift: [s.from > base.from ? 2 : 0, s.from < base.from ? 2 : 0, s.to < base.to ? 2 : 0], edge: false })
  const sg = stagedOf({ first: steps[k], log: steps.slice(k + 1), snaps: [base, ...later] }, { target: row.sym || null })
  return { staged: sg.staged, was, rebased: true, approx: !exact, unread: !sg.read, msMin }
}

const pairsIn = (dir) => {
  const p = existsSync(join(dir, 'pairs')) ? join(dir, 'pairs') : dir
  return readdirSync(p).filter((n) => /^pair-\d+$/.test(n) && statSync(join(p, n)).isDirectory()).map((n) => join(p, n))
}
const rowsOf = (f) => readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
/** verdict.py other_switch: a switch the core counts do not hold (another trigger, or any row of the range board) */
const TRIGGERS = new Set(['typed', 'click', 'arrow'])
const otherSwitch = (r) => r.surface === 'charts' && (!TRIGGERS.has(r.trigger) || (r.board || 'charts') !== 'charts')

/** {folder, side, design, xstaged: [before, after], origin60: [before, after], rebased, approx, unread, late} per folder and side */
export function readFolder(dir) {
  const out = []
  for (const side of ['base', 'cand']) {
    const o = { folder: basename(dir), side, designs: new Set(), pairs: 0, xstaged: [0, 0], origin60: [0, 0], range: [0, 0], rebased: 0, approx: 0, unread: 0, late: 0, cleared: [] }
    for (const p of pairsIn(dir)) {
      const f = join(p, side, 'results.jsonl'); if (!existsSync(f)) continue
      try { o.designs.add(JSON.parse(readFileSync(join(p, 'pair.json'), 'utf8')).design ?? 1) } catch { o.designs.add('?') }
      o.pairs++
      for (const r of rowsOf(f)) {
        if (!otherSwitch(r) || r.ms == null) continue
        for (const c of r.charts || []) {
          const was = !!(c.staged && c.staged.length)
          const x = was ? reclassify(r, c) : { staged: [], rebased: false }
          const now = !!x.staged.length
          o.xstaged[0] += was; o.xstaged[1] += now
          if (r.trigger === 'range') { o.range[0] += was; o.range[1] += now }
          if (r.trigger === 'range' && r.range === 'Origin' && c.tf === '60') { o.origin60[0] += was; o.origin60[1] += now }
          if (x.rebased) { o.rebased++; if (x.approx) o.approx++; if (x.msMin != null && x.msMin > GOAL_MS) o.late++ }
          if (x.unread) o.unread++
          if (was && !now) o.cleared.push(`${basename(p)} ${r.sym} ${r.trigger}${r.range ? ' ' + r.range : ''}@${c.tf}`)
        }
      }
    }
    o.designs = [...o.designs].join(',')
    out.push(o)
  }
  return out
}

export function selfCheck() {
  const fails = []
  const R = (fr, tr, at, hk = '50000|1', ni = 49999) => ({ at, sym: 'X', tf: '60', hk, ni, fr, tr })
  const snap = (label, at, visN, from, to, x = {}) => ({ label, at, rows: 50000, visN, from, to, oldest: 1, ...x })
  const F = (fr, tr, x = {}) => { const s = R(fr, tr, 0); delete s.at; return { ...s, ...x } }   // a design-6 first read: no `at`
  const origin = [F(50033.77, -49965.23), R(63.6, 3.95, 0)]
  // (a) "origin -> right edge" (design 6, DG at c-d6w pair 1): a pending read older than the delayed first read: cleared, exact
  const a = reclassify({ trigger: 'range', range: 'Origin', ms: 40, sym: 'X' }, { staged: ['view moved'], trace: { first: { ...origin[0] }, log: [{ ...origin[1], at: 294 }],
    snaps: [snap('first', 583, 35, 10, 20), snap(60, 1044, 35, 10, 20, { shift: [0, 0, 0] })] } })
  if (a.staged.length || !a.rebased || a.approx || a.msMin !== 334) fails.push(`origin read after a pending read: ${JSON.stringify(a)}, wanted cleared, re-based exactly, ms at least 334`)
  // (b) the old view first, the move 1,150 ms later (GLD): cleared, approximate (the base is re-taken)
  const b = reclassify({ trigger: 'range', range: 'Origin', ms: 20, sym: 'X' }, { staged: ['filled', 'bars shifted', 'view moved'], trace: { first: F(2174.81, 134.93),
    log: [{ ...R(2174.81, 134.93, 94), hk: '55995|1' }, { ...R(51151.87, -48842.13, 1170) }],
    snaps: [snap('first', 20, 2176, 1781186400, 1798128000), snap(300, 1188, 2311, 1378317600, 1397480400, { shift: [0, 2311, 2176] }), snap('end', 2546, 2311, 1378317600, 1397480400, { shift: [0, 2311, 2176] })] } })
  if (b.staged.length || !b.rebased || !b.approx || b.msMin !== 114) fails.push(`the old view first, the move later: ${JSON.stringify(b)}, wanted cleared (approx), ms at least 114`)
  // (c) a REAL reversal: at the origin first, then back at the right edge: still staged
  const c = reclassify({ trigger: 'range', range: 'Origin', ms: 40, sym: 'X' }, { staged: ['view moved'], trace: { first: { ...origin[0], at: 20 }, log: [{ ...origin[1], at: 300 }],
    snaps: [snap('first', 20, 35, 10, 20), snap(300, 310, 35, 10, 20, { shift: [0, 0, 0] })] } })
  if (!c.staged.some((w) => w.startsWith('view moved')) || c.rebased) fails.push(`a real reversal: ${JSON.stringify(c)}, wanted staged, not re-based`)
  // (d) rows filling under the moved view (DD: "filled 35->69, older in, no view move"): still staged, not re-based
  const d = reclassify({ trigger: 'range', range: 'Origin', ms: 40, sym: 'X' }, { staged: ['filled'], trace: { first: { ...R(5130.77, -5063.23, 0), at: 13 }, log: [{ ...R(5130.77, -5063.23, 161), hk: '7093|1' }],
    snaps: [snap('first', 13, 35, 100, 200), snap(300, 313, 69, 90, 200, { shift: [0, 34, 0] })] } })
  if (!d.staged.some((w) => w.startsWith('filled')) || d.rebased) fails.push(`a fill under the moved view: ${JSON.stringify(d)}, wanted staged (filled), not re-based`)
  // (e) the pending prefix re-based, and the rows then fill under the new view: still staged (approx)
  const e = reclassify({ trigger: 'range', range: 'Origin', ms: 20, sym: 'X' }, { staged: ['x'], trace: { first: F(63.6, 3.95), log: [{ ...R(5130.77, -5063.23, 400) }],
    snaps: [snap('first', 20, 65, 500, 600), snap(150, 420, 35, 100, 200), snap(600, 900, 69, 90, 200)] } })
  if (!e.staged.some((w) => w.startsWith('filled')) || !e.rebased) fails.push(`re-based, then a fill: ${JSON.stringify(e)}, wanted staged (filled), re-based`)
  // (g) pending, at the origin, then back at the right edge: re-based at the FIRST origin read, the reversal still staged
  const g = reclassify({ trigger: 'range', range: 'Origin', ms: 20, sym: 'X' }, { staged: ['x'], trace: { first: F(63.6, 3.95), log: [{ ...R(5130.77, -5063.23, 400) }, { ...R(63.6, 3.95, 700) }],
    snaps: [snap('first', 20, 65, 500, 600), snap(150, 420, 35, 100, 200), snap(600, 900, 35, 100, 200)] } })
  if (!g.staged.some((w) => w.startsWith('view moved (5130.77/-5063.23 -> 63.6/3.95')) || !g.rebased) fails.push(`re-based, then a reversal: ${JSON.stringify(g)}, wanted staged (view moved back), re-based`)
  // (f) another range is never re-based
  const f = reclassify({ trigger: 'range', range: '3M', ms: 20, sym: 'X' }, { staged: ['view moved'], trace: { first: { ...R(5669.16, 298.38, 0), at: 111 }, log: [{ ...R(5618.72, 298.38, 209) }],
    snaps: [snap('first', 111, 4000, 1, 2), snap('end', 934, 4000, 1, 2, { shift: [0, 0, 0] })] } })
  if (!f.staged.some((w) => w.startsWith('view moved')) || f.rebased) fails.push(`a 3M press: ${JSON.stringify(f)}, wanted staged, not re-based`)
  return fails
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/switch-rig/reclassify.mjs')) {
  const a = process.argv.slice(2)
  if (a.includes('--self-check')) {
    const fails = selfCheck()
    for (const f of fails) console.log('self-check FAILED:', f)
    console.log(fails.length ? `${fails.length} failure(s)` : 'reclassify self-check: an origin read after a pending read and the old view before the move are cleared (exact / approximate, re-timed); a real reversal, a fill under the moved view, a fill or a reversal after the re-base and a 3M press stay staged')
    process.exit(fails.length ? 1 : 0)
  }
  if (!a.length) { console.log('node reclassify.mjs <run folder> [...]   |   --self-check'); process.exit(2) }
  const pad = (v, n) => String(v).padStart(n)
  console.log(`${'folder'.padEnd(12)}${'side'.padEnd(6)}${'design'.padStart(7)}${'pairs'.padStart(6)}  ${'staged other (6 -> 7)'.padStart(22)}${'range'.padStart(12)}${'Origin@60'.padStart(12)}${'rebased'.padStart(9)}${'approx'.padStart(8)}${'late'.padStart(6)}${'unread'.padStart(8)}`)
  const tot = {}
  for (const dir of a) for (const o of readFolder(dir)) {
    console.log(`${o.folder.padEnd(12)}${o.side.padEnd(6)}${pad(o.designs, 7)}${pad(o.pairs, 6)}  ${pad(`${o.xstaged[0]} -> ${o.xstaged[1]}`, 22)}${pad(`${o.range[0]} -> ${o.range[1]}`, 12)}${pad(`${o.origin60[0]} -> ${o.origin60[1]}`, 12)}${pad(o.rebased, 9)}${pad(o.approx, 8)}${pad(o.late, 6)}${pad(o.unread, 8)}`)
    const T = tot[o.side] ||= { xstaged: [0, 0], range: [0, 0], origin60: [0, 0], rebased: 0, approx: 0, late: 0, unread: 0 }
    for (const k of ['xstaged', 'range', 'origin60']) { T[k][0] += o[k][0]; T[k][1] += o[k][1] }
    for (const k of ['rebased', 'approx', 'late', 'unread']) T[k] += o[k]
    if (process.argv.includes('--list')) for (const x of o.cleared) console.log(`    cleared ${x}`)
  }
  for (const [side, T] of Object.entries(tot)) console.log(`${'TOTAL'.padEnd(12)}${side.padEnd(6)}${pad('', 7)}${pad('', 6)}  ${pad(`${T.xstaged[0]} -> ${T.xstaged[1]}`, 22)}${pad(`${T.range[0]} -> ${T.range[1]}`, 12)}${pad(`${T.origin60[0]} -> ${T.origin60[1]}`, 12)}${pad(T.rebased, 9)}${pad(T.approx, 8)}${pad(T.late, 6)}${pad(T.unread, 8)}`)
  console.log('staged other = the staged charts of verdict.py\'s other switches (tf, date, range, the range board\'s clicks), timed rows. rebased = Origin presses design 7 paints later (the pending reads dropped); approx = re-based on a new snapshot (candle-level facts dropped); late = re-based with design 7\'s ms past 60 ms at least; unread = no trace, or re-based with no snapshot after the move: kept staged as written.')
}
