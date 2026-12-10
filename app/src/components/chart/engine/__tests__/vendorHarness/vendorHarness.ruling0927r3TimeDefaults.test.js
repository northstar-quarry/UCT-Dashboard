// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.ruling0927r3TimeDefaults.test.js
//
// ─── ⭐⭐ RULING-0927 r3 (2026-12-10) — THE `input.time` DEFAULT FORMS FIVE CAPTURES WITNESS ─────────────────────────
//
// Evidence: `docs/pine/evidence/2026-12-10-ruling-0927-c45-captures/EVIDENCE.md`. Each capture below is graded WHOLE by
// the harness (no edited source) and must MATCH; each form is then read by the shared reader
// (`runtimeInputs.js::timeInputDefaultOf`) to the exact millisecond TradingView's own plot shows.
//   · Q-D1 `vw-input-time-default-spy-1d/-15-`: "20 Feb 2020", "20 Feb 2020 15:30", "2020-02-20" — NO zone is GMT+0
//     (not the exchange's), on the daily AND the 15-minute chart;
//   · Q-D4 `vw-input-time-forms-str-`: "2022-05-18T00:00:00", "… 00:00:00 +0000", "… +0530", "… GMT-5" (natural sign);
//   · Q-D2 `vw-input-time-zones-str-`: "… 00:00:00 GMT+10" (= UTC+10), the short "+530";
//   · Q-D4 `vw-input-time-forms-ms-`: a literal millisecond count.
// ⛔ `timestamp(timezone, y, m, d, …)` as a default does not COMPILE on TradingView (`batch-results/
//   vw-input-time-forms-tzarg-spy-d.json`, `-zones-tzarg-`): refused by name. ⛔ `confirm = true` stays refused.
// ⛔ CONTROL: every spelling no capture holds keeps refusing by name.
import { describe, it, expect } from 'vitest'
import path from 'node:path'

import { gradeCapture, loadCapture, HARNESS_DIR } from './harness'
import { timeInputDefaultOf, runtimeInputSpecsOf, witnessedTimeDefault } from '../../runtime/runtimeInputs.js'
import { parseWholeExpression, lexPine } from '../../ast/pine.js'

const T = 120000
const capture = (id) => loadCapture(path.join(HARNESS_DIR, `${id}.json`)).capture
const reader = (def) => {
  const lexed = lexPine(`input.time(${def})`)
  return timeInputDefaultOf(parseWholeExpression(lexed.tokens || lexed), () => null, {})
}
/** TradingView's value for a plot, by title, on the capture's newest row (each is a constant across bars). */
function tvValue(cap, title) {
  const plot = cap.study.plots.find((p) => p.title === title)
  expect(plot, title).toBeTruthy()
  const f = cap.plotValues.fields.indexOf(plot.id)
  const vals = cap.plotValues.rows.map((r) => r[f]).filter((v) => v !== null && v !== undefined)
  expect(vals.length, title).toBeGreaterThan(0)
  expect(new Set(vals).size, `${title} is one constant`).toBe(1)
  return vals[0]
}

const FORMS = [
  // [capture id, plot title, the default as written, unit (ms | days)]
  ['vw-input-time-default-spy-1d-2026-12-10', 'T01_t1_ms', 'timestamp("20 Feb 2020")', 'ms'],
  ['vw-input-time-default-spy-1d-2026-12-10', 'T02_t2_ms', 'timestamp("20 Feb 2020 15:30")', 'ms'],
  ['vw-input-time-default-spy-1d-2026-12-10', 'T03_t3_ms', 'timestamp("2020-02-20")', 'ms'],
  ['vw-input-time-default-spy-15-2026-12-10', 'T01_t1_ms', 'timestamp("20 Feb 2020")', 'ms'],
  ['vw-input-time-default-spy-15-2026-12-10', 'T02_t2_ms', 'timestamp("20 Feb 2020 15:30")', 'ms'],
  ['vw-input-time-default-spy-15-2026-12-10', 'T03_t3_ms', 'timestamp("2020-02-20")', 'ms'],
  ['vw-input-time-forms-str-spy-1d-2026-12-10', 'F00_T16_FORM_CONTROL_DAYS', 'timestamp("18 May 2022 00:00 +0000")', 'days'],
  ['vw-input-time-forms-str-spy-1d-2026-12-10', 'F01_iso_datetime_DAYS', 'timestamp("2022-05-18T00:00:00")', 'days'],
  ['vw-input-time-forms-str-spy-1d-2026-12-10', 'F02_seconds_plus0000_DAYS', 'timestamp("18 May 2022 00:00:00 +0000")', 'days'],
  ['vw-input-time-forms-str-spy-1d-2026-12-10', 'F03_plus0530_DAYS', 'timestamp("18 May 2022 00:00 +0530")', 'days'],
  ['vw-input-time-forms-str-spy-1d-2026-12-10', 'F04_gmt_minus5_DAYS', 'timestamp("18 May 2022 00:00 GMT-5")', 'days'],
  ['vw-input-time-zones-str-spy-1d-2026-12-10', 'T01_gmt_plus_10_ms', 'timestamp("01 Jan 2000 00:00:00 GMT+10")', 'ms'],
  ['vw-input-time-zones-str-spy-1d-2026-12-10', 'T02_plus_530_ms', 'timestamp("01 Jan 2000 00:00 +530")', 'ms'],
  ['vw-input-time-forms-ms-spy-1d-2026-12-10', 'F06_literal_ms_DAYS', '1652832000000', 'days'],
]

// The harness grades each capture WHOLE, with no edit. A plot of the bare constant (`plot(t1)`) is a row our pane
// hides (a constant draws no series), so the harness can grade its VALUE but not its colour: such a row reads
// INCONCLUSIVE with "values agree", and is held to exactly that. The rows that decide a member's chart are the
// `time >= t` rows (D01..D03): each must MATCH on every bar, on the daily and the 15-minute chart.
describe('RULING-0927 r3 — each witnessing capture, graded whole with no edit', () => {
  it.each(['vw-input-time-default-spy-1d-2026-12-10', 'vw-input-time-default-spy-15-2026-12-10',
    'vw-input-time-zones-str-spy-1d-2026-12-10'])('%s: every `time >= t` row MATCHES; every constant row\'s values agree', (id) => {
    const g = gradeCapture(capture(id))
    const rows = g.verdict.plots
    const d = rows.filter((p) => /^D0\d_/.test(p.title))
    const t = rows.filter((p) => /^T0\d_/.test(p.title))
    expect(d.length + t.length).toBeGreaterThanOrEqual(4)
    for (const p of d) expect(p.verdict, `${p.title}: ${p.reason}`).toBe('MATCH')
    for (const p of t) expect(p.reason, p.title).toMatch(/^values agree, but .*hidden \(constant\)/)
    for (const p of rows) expect(p.verdict, `${p.title}: ${p.reason}`).not.toBe('MISMATCH')
  }, T)

  // The two probes that plot ONLY constants draw nothing on our pane, so the harness has no row to grade: their
  // values are held by the reader rows below, never credited from this grade.
  it.each(['vw-input-time-forms-str-spy-1d-2026-12-10', 'vw-input-time-forms-ms-spy-1d-2026-12-10'])(
    '%s: graded INCONCLUSIVE only because every plot is a constant (the default itself is not refused)', (id) => {
      const g = gradeCapture(capture(id))
      expect(g.verdict.verdict).toBe('INCONCLUSIVE')
      expect(g.verdict.reason).toMatch(/declares nothing a chart can draw/)
      expect(g.verdict.reason).not.toMatch(/input-kind|captured form|confirm/)
    }, T)
})

describe('RULING-0927 r3 — every witnessed form reads to TradingView\'s own value', () => {
  it.each(FORMS)('%s %s: input.time(%s)', (id, title, def, unit) => {
    const want = tvValue(capture(id), title)
    const r = reader(def)
    expect(r.skip, def).toBeUndefined()
    const got = unit === 'days' ? r.ms / 86400000 : r.ms
    expect(Math.abs(got - want), `${def}: ${got} vs TradingView ${want}`).toBeLessThanOrEqual(unit === 'days' ? 1e-9 : 0)
  })

  it('no zone is GMT+0, not the exchange\'s: "20 Feb 2020 15:30" is 15:30Z on a New York symbol too', () => {
    const { specs } = runtimeInputSpecsOf('//@version=5\nindicator("t")\nt = input.time(timestamp("20 Feb 2020 15:30"), "t")\nplot(close)\n',
      { symbol: { ticker: 'SPY', exchange: 'AMEX' } })
    expect(specs.find((s) => s.key === 't').default).toBe(Date.UTC(2020, 1, 20, 15, 30))
  })
})

describe('RULING-0927 r3 — what stays refused, by name', () => {
  it.each([
    'timestamp("UTC", 2022, 5, 18, 0, 0)',
    'timestamp("GMT", 2022, 5, 18, 0, 0)',
    'timestamp("UTC+5:30", 2000, 1, 1, 0, 0)',
  ])('⛔ input.time(%s): TradingView does not compile a timezone-argument default (the tzarg witness)', (def) => {
    expect(reader(def).skip).toMatch(/does not compile[\s\S]*vw-input-time-forms-tzarg-spy-d\.json/)
  })

  // CONTROL — spellings no capture holds; each one alone flips the reader if the gate were widened past the witness
  it.each([
    '18 May 2022 00:00 GMT',          // zone name with no offset
    '18 May 2022 00:00 EST',          // a named zone
    '2022-05-18 00:00',               // space-separated ISO time
    '2022-05-18T00:00:00Z',           // ISO with Z
    '2022-05-18T00:00:00+05:30',      // ISO with an offset
    '2022-05-18T00:00',               // ISO without seconds
    'Wed, 18 May 2022 00:00 +0000',   // a weekday
    'Jan 01 2023 00:00:00',           // month first (`vw-input-time-month-first.pine`, not yet captured)
    '01 Jan 2023 00:00:00',           // seconds with no zone
    '18 May 2022 00:00 -0500',        // a numeric WEST offset (only `+hhmm` is captured)
  ])('⛔ CONTROL timestamp("%s") is not a witnessed form and refuses by name', (text) => {
    expect(witnessedTimeDefault(text), text).toBe(false)
    const r = reader(`timestamp("${text}")`)
    expect(r.ms, text).toBeUndefined()
    // refused by name: either a date this pane does not read, or one read but not in a captured form
    expect(r.skip).toMatch(/is not a date this pane reads exactly|not written in the captured form[\s\S]*RULING-0927 r1/)
  })

  // (engine 105, `1e794e58ca`) a `confirm = true` input now waits for the member's pick: its spec carries `pick`, and
  // the author's default is never served (TradingView creates no study until a time is picked)
  it('⛔ confirm = true: the author\'s default is not served, in a witnessed form either (it waits for the pick)', () => {
    const { specs } = runtimeInputSpecsOf('//@version=5\nindicator("t")\nt = input.time(timestamp("20 Feb 2020"), "t", confirm = true)\nplot(close)\n')
    const t = specs.find((s) => s.key === 't')
    expect(t && t.pick).toBe('time')
    expect(t.default).toBeUndefined()
  })
})
