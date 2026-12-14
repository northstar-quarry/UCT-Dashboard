// ⭐⭐ (2026-12-13, set d relative_strength-D003) A JAVASCRIPT INDICATOR'S DATE SETTING.
//
// "Performance since a date", "anchored from the March low", "relative strength since the start date": a day the member
// picks. The panel had no date setting, so the build declared an int and the member typed 20260102 into a number box.
// Held here:
//   * `{ type: 'date', default: 'YYYY-MM-DD' }` is stored as a `string` held to `defSchema.DATE_INPUT_PATTERN`, and the
//     settings dialog shows it as a date picker (`fieldFromInput` -> `date`);
//   * the run reads the member's day, spelled as `bar.session.day`, so `bar.session.day >= bar.input.start` moves the
//     anchor when the member picks another day;
//   * a stored value that is not a real calendar day (a typed number, "2026-02-30") runs at the default;
//   * a default that is not a calendar day is refused by name.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { validateDefinition, DATE_INPUT_PATTERN } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript, storedInputOf, isCalendarDay } from '../builder/authoring/jsScriptAnswer.js'
import { fieldFromInput } from '../indicatorRegistry'
import './jsLane/install.js'

// 40 daily bars from 2025-12-01 (weekdays only), close = 100 + i
const BARS = []
for (let d = Date.parse('2025-12-01T00:00:00Z'), i = 0; BARS.length < 40; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd === 0 || wd === 6) continue
  BARS.push({ t: d / 1000, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 })
  i += 1
}
const DAY = (j) => new Date(BARS[j].t * 1000).toISOString().slice(0, 10)
const CTX = () => ({ tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

const SINCE = `indicator({
  name: 'Change since a date', pane: 'own',
  inputs: { start: { type: 'date', default: '${'2025-12-10'}', label: 'Start date' } },
  outputs: { pct: { type: 'line', label: '% since start' } },
  compute(bar) {
    const s = bar.state
    if (s.base === undefined && bar.session.day >= bar.input.start) s.base = bar.close
    return { pct: s.base === undefined ? null : (bar.close / s.base - 1) * 100 }
  },
})`

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

async function stored(source, id) {
  const ok = await checkJs(source, { bars: BARS })
  expect(ok).toMatchObject({ ok: true })
  return definitionFromScript({ source }, ok.meta, { id })
}
// the expected line when the anchor is bar j: null before it, the % change from its close after
const expected = (j) => BARS.map((b, i) => (i < j ? null : (b.c / BARS[j].c - 1) * 100))
const close = (a, b) => a.length === b.length && a.every((v, i) => (v === null ? b[i] === null : Math.abs(v - b[i]) < 1e-9))

describe('a date setting of a JavaScript indicator', () => {
  it('⭐⭐ is stored as a day held to the date pattern, validates, and the panel shows a date picker', async () => {
    const d = await stored(SINCE, 'u_since')
    const inp = d.inputs.find((i) => i.key === 'start')
    expect(inp).toMatchObject({ key: 'start', label: 'Start date', type: 'string', default: '2025-12-10', pattern: DATE_INPUT_PATTERN })
    expect(validateDefinition(d).errors || []).toEqual([])
    expect(fieldFromInput(inp)).toMatchObject({ key: 'start', type: 'date' })
    // CONTROL: a session setting (also a patterned string) stays a session box, a plain string a text box
    expect(fieldFromInput(storedInputOf('s', { type: 'session', default: '0930-1600' })).type).not.toBe('date')
    expect(fieldFromInput({ key: 't', type: 'string', default: 'x' }).type).toBe('text')
  })

  it('⭐⭐ the run anchors on the member\'s day, and another day moves it', async () => {
    const d = await stored(SINCE, 'u_since')
    const at = (inputs) => { const c = computeFor(d, BARS, inputs, CTX()); expect(columnErrors(c)).toEqual({}); return vals(c.pct) }
    const j0 = BARS.findIndex((b, i) => DAY(i) >= '2025-12-10')
    expect(close(at({}), expected(j0))).toBe(true)
    expect(close(at({ start: DAY(20) }), expected(20))).toBe(true)
    // a weekend day anchors on the next session
    const sat = '2025-12-13', jMon = BARS.findIndex((b, i) => DAY(i) >= sat)
    expect(close(at({ start: sat }), expected(jMon))).toBe(true)
  })

  it('⭐ a stored value that is not a calendar day runs at the default', async () => {
    const d = await stored(SINCE, 'u_since')
    const base = vals(computeFor(d, BARS, {}, CTX()).pct)
    for (const odd of [20251220, '2025-02-30', 'soon', '']) {
      const c = computeFor(d, BARS, { start: odd }, CTX())
      expect(columnErrors(c)).toEqual({})
      expect(vals(c.pct)).toEqual(base)
    }
  })

  it('⛔ a default that is not a calendar day is refused by name; storedInputOf refuses it too', async () => {
    const bad = await checkJs(SINCE.replace("'2025-12-10'", '20251210'), { bars: BARS })
    expect(bad.ok).toBe(false)
    expect(String(bad.error)).toMatch(/inputs\.start: a date setting's default is a calendar day spelled YYYY-MM-DD/)
    expect(storedInputOf('s', { type: 'date', default: '2026-02-30' })).toBe(null)
    expect(isCalendarDay('2024-02-29')).toBe(true)
    expect(isCalendarDay('2025-02-29')).toBe(false)
  })
})
