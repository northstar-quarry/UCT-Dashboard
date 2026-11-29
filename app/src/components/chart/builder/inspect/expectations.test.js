// ⭐⭐ H5 — the expected-signal rails, on hand-built fixtures: a mark that passes; one that fails after an
// edit, naming the bar; a bar the chart does not hold, named "not checked"; a definition without marks
// unchanged; and the schema's own answer on the stored field.
import { describe, it, expect, vi } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { evaluateFormula } from '../evaluateFormula'
import { buildDefinition } from '../buildDefinition'
import { BUILDER_INPUT_SCOPE } from '../builderInputs'
import { computeHeadless } from '../../engine/headlessCompute'
import { validateDefinition } from '../../engine/defSchema'
import { validateUserDefinitions } from '../../engine/nativeRegistry'
import {
  MARK_STATUS, checkMarks, withMarks, marksOf, markFor, addMark, removeMark, newlyFailing, failureLines, barDate,
} from './expectations'
import { loadMarkCompute, markComputeNow } from './markCompute'

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const CHART = { bars: BARS, symbol: 'AAPL', tf: 'D', compute: computeHeadless }

function docOf(source, name = 'Signal') {
  const parsed = parseFormula(source)
  if (!parsed.ok) throw new Error(parsed.error)
  const ev = evaluateFormula(source, BUILDER_INPUT_SCOPE)
  return buildDefinition({ defId: 'u_0123456789ab', name, source, ast: parsed.ast, mode: ev.verdict.mode, readback: ev.readback })
}
const mark = (t, expectFire, extra = {}) => ({ t, symbol: 'AAPL', tf: 'D', output: 'value', expect: expectFire, ...extra })

describe('H5 checkMarks', () => {
  it('⭐ a mark that passes', () => {
    const doc = docOf('close > 12')
    const chk = checkMarks(doc, [mark('2026-01-08', true), mark('2026-01-05', false)], CHART)   // close 13 · close 10
    expect(chk.results.map((r) => r.status)).toEqual([MARK_STATUS.PASS, MARK_STATUS.PASS])
    expect(chk.failing).toEqual([])
    expect(chk.passing).toBe(2)
  })

  it('⭐⭐ a mark that FAILS after an edit names the bar, what was expected, what it gives, and the parts', () => {
    const marks = [mark('2026-01-08', true)]                                       // close 13 should fire
    const before = checkMarks(docOf('close > 12'), marks, CHART)
    const after = checkMarks(docOf('close > 12 && close < 13'), marks, CHART)      // the edit
    expect(before.failing).toEqual([])
    const broken = newlyFailing(before, after)
    expect(broken).toHaveLength(1)
    expect(broken[0].status).toBe(MARK_STATUS.FAIL)
    expect(broken[0].date).toBe('2026-01-08')
    expect(broken[0].got).toBe(false)
    const text = failureLines(broken[0]).join('\n')
    expect(text).toContain('2026-01-08')
    expect(text).toContain('should fire here')
    expect(text).toContain('expected it to fire, and it does not')
    // H6's own words for the condition's parts on that bar
    expect(text).toContain('It does not hold on this bar.')
    expect(text).toMatch(/was 13; it needed to be below .*\(13\)/)
  })

  it('a mark that should not fire, and does after the edit, fails by name', () => {
    const chk = checkMarks(docOf('close > 15'), [mark('2026-01-13', false)], CHART)   // close 16
    expect(chk.failing).toHaveLength(1)
    expect(chk.failing[0].reason).toBe('expected it not to fire, and it does')
  })

  it('⭐ a bar the chart does not hold is "not checked here", named, never passed', () => {
    const chk = checkMarks(docOf('close > 12'), [mark('2025-06-02', true)], CHART)
    expect(chk.results[0].status).toBe(MARK_STATUS.NOT_CHECKED)
    expect(chk.results[0].reason).toContain('does not hold the bar 2025-06-02')
    expect(chk.results[0].reason).toContain('2026-01-05 to 2026-01-14')
    expect(chk.passing).toBe(0)
    expect(chk.failing).toEqual([])
  })

  it('a mark on another symbol or timeframe is "not checked here", named', () => {
    const chk = checkMarks(docOf('close > 12'), [mark('2026-01-08', true, { symbol: 'MSFT' }), mark('2026-01-08', true, { tf: '60' })], CHART)
    expect(chk.results.map((r) => r.status)).toEqual([MARK_STATUS.NOT_CHECKED, MARK_STATUS.NOT_CHECKED])
    expect(chk.results[0].reason).toContain('MSFT')
    expect(chk.results[1].reason).toContain('60')
  })

  it('a mark is never passed while the check is loading', () => {
    const chk = checkMarks(docOf('close > 12'), [mark('2026-01-08', true)], { ...CHART, compute: null })
    expect(chk.results[0].status).toBe(MARK_STATUS.NOT_CHECKED)
    expect(chk.results[0].reason).toContain('still loading')
  })

  it('an output that drew nothing on any bar is "not checked here", never "did not fire"', () => {
    const blank = () => ({ outputs: [{ key: 'value', values: BARS.map(() => NaN) }] })
    const chk = checkMarks(docOf('close > 12'), [mark('2026-01-08', false)], { ...CHART, compute: blank })
    expect(chk.results[0].status).toBe(MARK_STATUS.NOT_CHECKED)
    expect(chk.results[0].reason).toContain('has no value on any bar')
  })

  it('⛔ behind the member-script gate: off, every mark is "not checked here" with the reason, never passed', async () => {
    vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '')
    try {
      const compute = await loadMarkCompute()
      expect(markComputeNow()).toBe(compute)
      const chk = checkMarks(docOf('close > 12'), [mark('2026-01-08', true)], { ...CHART, compute })
      expect(chk.results[0].status).toBe(MARK_STATUS.NOT_CHECKED)
      expect(chk.results[0].reason).toContain('not switched on here')
      vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
      expect(await loadMarkCompute()).toBe(computeHeadless)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('an output the edit removed fails, by name', () => {
    const chk = checkMarks(docOf('close > 12'), [mark('2026-01-08', true, { output: 'gone' })], CHART)
    expect(chk.failing[0].reason).toContain('no longer has the output "gone"')
  })
})

describe('H5 marks in the document', () => {
  it('⭐ a definition without marks is unchanged: the same object, the same bytes', () => {
    const doc = docOf('close > 12')
    const bytes = JSON.stringify(doc)
    expect(withMarks(doc, [])).toBe(doc)
    expect(JSON.stringify(withMarks(doc, []))).toBe(bytes)
    expect('expectations' in doc.meta).toBe(false)
  })

  it('marks ride meta.expectations, validate, and are dropped (not left empty) when all are removed', () => {
    const doc = docOf('close > 12')
    const m = markFor({ bars: BARS, index: 3, symbol: 'AAPL', tf: 'D', output: 'value', expect: true })
    expect(m).toEqual({ t: '2026-01-08', symbol: 'AAPL', tf: 'D', output: 'value', expect: true })
    const marked = withMarks(doc, addMark([], m))
    expect(marksOf(marked)).toEqual([m])
    expect(validateDefinition(marked).ok).toBe(true)
    // ⭐ and through the save door itself (the schema + the ast lane's own gates)
    const door = validateUserDefinitions([marked])
    expect(door.errors).toEqual([])
    expect(door.defs).toHaveLength(1)
    const cleared = withMarks(marked, removeMark(marksOf(marked), m))
    expect('expectations' in cleared.meta).toBe(false)
    expect(JSON.stringify(cleared)).toBe(JSON.stringify(doc))
  })

  it('a second mark on the same bar replaces the first', () => {
    const a = mark('2026-01-08', true)
    expect(addMark([a], { ...a, expect: false })).toEqual([{ ...a, expect: false }])
  })

  it('the schema refuses an empty list, an unknown field and a non-boolean expect, by path', () => {
    const doc = docOf('close > 12')
    const errs = (exp) => validateDefinition({ ...doc, meta: { ...doc.meta, expectations: exp } }).errors.join('\n')
    expect(errs([])).toContain('meta.expectations: expected at least one mark')
    expect(errs([{ ...mark('2026-01-08', true), index: 3 }])).toContain('meta.expectations[0].index: unknown mark field')
    expect(errs([mark('2026-01-08', 'yes')])).toContain('meta.expectations[0].expect')
    expect(errs([mark('2026-01-08', true, { tf: 'nope' })])).toContain('meta.expectations[0].tf')
    expect(errs([mark('2026-01-08', true), mark('2026-01-08', false)])).toContain('meta.expectations[1]: a second mark')
  })

  it('a unix bar time reads as a date and minute', () => {
    expect(barDate(Date.UTC(2026, 2, 5, 14, 30) / 1000)).toBe('2026-03-05 14:30')
    expect(barDate('2026-03-05')).toBe('2026-03-05')
  })
})
