// UIE PHASE 6 (OPEN-FINDINGS-2026-10 §1) — "RSI with level lines" can carry an alert. The browser
// preflight (evaluability, lane alert) mirrors alert_user_series: an `hlines` guide is refused for
// ITSELF (gate `presentation`), its data siblings are not, and the refusal speaks member words.
// (Both lanes over the same cases: tests/fixtures/ast/p1_evaluability_alert.json.)
import { describe, it, expect } from 'vitest'
import { evaluability, LANES, STATUS } from './evaluability'

const RSI = { type: 'call', name: 'rsi', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 14 }] }
const MA = { type: 'call', name: 'sma', args: [RSI, { type: 'num', value: 9 }] }
const rsiWithLevels = () => ({
  id: 'u_0000000000c1', name: 'RSI + MA', version: 1,
  plots: [{ key: 'rsi', style: 'line' }, { key: 'ma', style: 'line' }, { key: 'levels', style: 'hlines', levels: [70, 30] }],
  compute: { kind: 'ast', fn: 'u_0000000000c1', ast: RSI, trees: { rsi: RSI, ma: MA }, scanPlot: 'rsi' },
})

describe('alert lane: level lines are a guide, not a blocker', () => {
  it('the RSI line and its MA are alertable — the guide no longer refuses its siblings', () => {
    for (const key of ['rsi', 'ma']) {
      const a = evaluability(rsiWithLevels(), key, LANES.ALERT)
      expect(a.status, key).toBe(STATUS.SUPPORTED)
      expect(String(a.reason || '')).not.toMatch(/sibling plot/)
    }
  })
  it('an alert on the guide itself is refused by name, in member words that point to the line', () => {
    const a = evaluability(rsiWithLevels(), 'levels', LANES.ALERT)
    expect(a.status).toBe(STATUS.REFUSED)
    expect(a.gate).toBe('presentation')
    expect(a.guard).toBe('alert:presentation')
    expect(a.reason).toMatch(/level lines — a guide drawn at fixed values/)
    expect(a.reason).toMatch(/Alert on the indicator's own line instead/)
    expect(a.reason).not.toMatch(/tree|lane admits a definition whole/)       // no engine language
  })
  it('a single-tree document\'s guide is refused too (it used to answer with the formula\'s own number)', () => {
    const d = { ...rsiWithLevels(), plots: [{ key: 'value', style: 'line' }, { key: 'levels', style: 'hlines', levels: [70, 30] }], compute: { kind: 'ast', fn: 'u_0000000000c1', ast: RSI } }
    expect(evaluability(d, 'value', LANES.ALERT).status).toBe(STATUS.SUPPORTED)
    expect(evaluability(d, 'levels', LANES.ALERT).gate).toBe('presentation')
  })
  it('unchanged: a DATA plot with no tree still refuses the whole definition (gate plot)', () => {
    const d = rsiWithLevels()
    d.plots.push({ key: 'signal', style: 'line' })
    const a = evaluability(d, 'rsi', LANES.ALERT)
    expect(a.status).toBe(STATUS.REFUSED)
    expect(a.gate).toBe('plot')
  })
  it('the chart lane is untouched — it already called the guide a guide (identical on master)', () => {
    const a = evaluability(rsiWithLevels(), 'levels', LANES.CHART, {})
    expect(a.reason).toBe('This is a guide line, which carries no value per bar.')
    expect(evaluability(rsiWithLevels(), 'rsi', LANES.CHART, {}).status).toBe(STATUS.SUPPORTED)
  })
})

describe('a JavaScript indicator can carry an alert and be screened', () => {
  const program = { id: 'u_0000000000c2', compute: { kind: 'script', source: 'indicator({})' },
    plots: [{ key: 'gap', style: 'line' }, { key: 'levels', style: 'hlines', levels: [0] }] }
  it('⭐ its outputs are supported by both, with the server deciding the rest', () => {
    for (const lane of [LANES.ALERT, LANES.SCAN]) {
      const a = evaluability(program, 'gap', lane)
      expect([a.status, a.final, a.authority], lane).toEqual([STATUS.SUPPORTED, false, 'server'])
      expect(a.note).toMatch(/program/)
      expect(evaluability(program, 'nope', lane).status, lane).toBe(STATUS.REFUSED)
      expect(evaluability(program, 'levels', lane).status, lane).toBe(STATUS.REFUSED)
    }
  })
  it('a screen reads one output (`scan_script.script_scan_spec`): with two it says so, and an alert is not affected', () => {
    const two = { ...program, plots: [...program.plots, { key: 'avg', style: 'line' }] }
    expect(evaluability(two, 'gap', LANES.SCAN)).toMatchObject({ status: STATUS.REFUSED, reason: expect.stringMatching(/reads one output and this program has 2/) })
    expect(evaluability(two, 'gap', LANES.ALERT).status).toBe(STATUS.SUPPORTED)
  })
  it('⭐ (2026-12-31) a pasted script that runs bar by bar is the server\'s to run too, alert and screen', () => {
    const run = { ...program, compute: { kind: 'runtime', outputs: { gap: 0 } } }
    expect(evaluability(run, 'gap', LANES.ALERT)).toMatchObject({ status: STATUS.SUPPORTED, final: false, authority: 'server' })
    expect(evaluability(run, 'gap', LANES.SCAN)).toMatchObject({ status: STATUS.SUPPORTED, final: false })
    expect(evaluability(run, 'nope', LANES.ALERT).status).toBe(STATUS.REFUSED)
    expect(evaluability({ ...program, compute: { kind: 'other' } }, 'gap', LANES.ALERT).guard, 'CONTROL: a kind no server lane runs').toBe('alert:lane')
  })
})
