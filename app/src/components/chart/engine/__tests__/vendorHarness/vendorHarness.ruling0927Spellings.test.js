// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.ruling0927Spellings.test.js
//
// ─── ⭐⭐ RULING-0927 SPELLINGS (2026-12-10) — THE REMAINING `input.time` DEFAULT SPELLINGS, AS TRADINGVIEW READS THEM ──
//
// Evidence: `docs/pine/evidence/2026-12-10-ruling-0927-spellings/EVIDENCE.md`, twelve captures
// (`vw-input-time-spell-{negoff,isospace,isooff-o01,-o02,-o04,-o05}-spy-{1d,15}-2026-12-10`). Each row of each capture
// is read by the shared reader (`runtimeInputs.js::timeInputDefaultOf`) from the capture's OWN source text and must
// equal, to the millisecond, the constant TradingView plotted for it on that chart:
//   · N01..N04 a WEST numeric offset: "-0400", the short "-400", "-0530", with seconds "hh:mm:ss -0400";
//   · S01..S03 ISO with no zone is GMT+0: "YYYY-MM-DD hh:mm", "YYYY-MM-DD hh:mm:ss" (seconds kept), "YYYY-MM-DDThh:mm";
//   · O01/O02/O04/O05 ISO `T` with a `±hh:mm` offset, with and without seconds.
// ⛔ An ISO `Z` suffix (O03, O06) is a TradingView COMPILE ERROR ("timestamp(s): unrecognized datetime format",
//   `batch-results/vw-input-time-spell-isooff-o03-spy-d.json`, `-o06-`): refused by name with that witness.
// ⛔ CONTROL: the spellings still unwitnessed keep refusing by name.
import { describe, it, expect } from 'vitest'
import path from 'node:path'

import { gradeCapture, loadCapture, HARNESS_DIR } from './harness'
import { timeInputDefaultOf, witnessedTimeDefault } from '../../runtime/runtimeInputs.js'
import { parseWholeExpression, lexPine } from '../../ast/pine.js'

const T = 120000
const capture = (id) => loadCapture(path.join(HARNESS_DIR, `${id}.json`)).capture
const reader = (def) => {
  const lexed = lexPine(`input.time(${def})`)
  return timeInputDefaultOf(parseWholeExpression(lexed.tokens || lexed), () => null, {})
}
function tvValue(cap, title) {
  const plot = cap.study.plots.find((p) => p.title === title)
  expect(plot, title).toBeTruthy()
  const f = cap.plotValues.fields.indexOf(plot.id)
  const vals = cap.plotValues.rows.map((r) => r[f]).filter((v) => v !== null && v !== undefined)
  expect(vals.length, title).toBeGreaterThan(0)
  expect(new Set(vals).size, `${title} is one constant`).toBe(1)
  return vals[0]
}
/** The probe's own `input.time(timestamp("…"), "<ROW>")` default for a row, read from the capture's source. */
function defaultOf(cap, row) {
  const m = new RegExp(`input\\.time\\((timestamp\\("[^"]*"\\)), "${row}"\\)`).exec(cap.source.text)
  expect(m, row).toBeTruthy()
  return m[1]
}

const CAPTURES = {
  negoff: ['N01', 'N02', 'N03', 'N04'],
  isospace: ['S01', 'S02', 'S03'],
  'isooff-o01': ['O01'], 'isooff-o02': ['O02'], 'isooff-o04': ['O04'], 'isooff-o05': ['O05'],
}
const ROWS = []
for (const [probe, rows] of Object.entries(CAPTURES)) {
  for (const tf of ['1d', '15']) for (const row of rows) ROWS.push([`vw-input-time-spell-${probe}-spy-${tf}-2026-12-10`, row])
}

describe('RULING-0927 spellings — every witnessed row reads to TradingView\'s own value, on 1D and 15', () => {
  it('twelve captures, nineteen rows... (the table is whole: 11 rows x 2 charts)', () => {
    expect(ROWS).toHaveLength(22)
  })

  it.each(ROWS)('%s %s', (id, row) => {
    const cap = capture(id)
    const def = defaultOf(cap, row)
    const want = tvValue(cap, `${row}_ms`)
    const r = reader(def)
    expect(r.skip, def).toBeUndefined()
    expect(r.ms, `${def}: ${r.ms} vs TradingView ${want}`).toBe(want)
    // the capture's own T16 control row agrees too, so the chart and the reader share the epoch
    expect(reader(defaultOf(cap, 'F00')).ms).toBe(tvValue(cap, 'F00_T16_FORM_CONTROL_ms'))
  })

  it.each(Object.keys(CAPTURES).map((p) => `vw-input-time-spell-${p}-spy-1d-2026-12-10`))(
    '%s: graded whole with no edit, no row MISMATCHES and none is refused', (id) => {
      const g = gradeCapture(capture(id))
      for (const p of g.verdict.plots || []) expect(p.verdict, `${p.title}: ${p.reason}`).not.toBe('MISMATCH')
      expect(String(g.verdict.reason || '')).not.toMatch(/input-kind|captured form|does not compile/)
    }, T)
})

describe('RULING-0927 spellings — what stays refused, by name', () => {
  it.each(['2022-05-18T09:30:15Z', '2022-05-18T09:30Z'])(
    '⛔ timestamp("%s"): the ISO `Z` suffix is a TradingView compile error, refused with that witness', (text) => {
      expect(witnessedTimeDefault(text)).toBe(false)
      const r = reader(`timestamp("${text}")`)
      expect(r.ms).toBeUndefined()
      expect(r.skip).toMatch(/does not compile[\s\S]*vw-input-time-spell-isooff-o03-spy-d\.json/)
    })

  // CONTROL — spellings no capture holds; each alone flips the reader if the gate were widened past the witness
  it.each([
    '18 May 2022 00:00 GMT',          // zone name with no offset
    '18 May 2022 00:00 EST',          // a named zone
    'Wed, 18 May 2022 00:00 +0000',   // a weekday
    // (seconds with no zone, '01 Jan 2023 00:00:00', was here until engine 154: read since, midnight UTC, `hist-check-619` c1, c2)
    '2022-05-18 09:30-04:00',         // space-separated ISO WITH an offset
    '2022-05-18T09:30:15-0400',       // ISO offset without the colon
    '2022-05-18T09:30:15+05',         // ISO offset with hours only
  ])('⛔ CONTROL timestamp("%s") is not a witnessed form and refuses by name', (text) => {
    expect(witnessedTimeDefault(text), text).toBe(false)
    const r = reader(`timestamp("${text}")`)
    expect(r.ms, text).toBeUndefined()
    expect(r.skip).toMatch(/is not a date this pane reads exactly|not written in the captured form[\s\S]*RULING-0927 r1/)
  })
})
