// ENGINE 139: `not na(level) and ta.crossover(close, level)` where the level becomes `na` only when it is crossed
// (`ast/levelCross.js`). The fast lane may keep the bar's own answer exactly where it IS the call's own (its previous run).
// Every accepted shape is computed by both engines on several price walks and compared bar by bar; every near miss is refused.
// The real reading: all 650 objects of `institutional-smc` on SPY (`vendorHarness.f4SpyDrawings`) and all of RDDT's, ids
// included (`vendorHarness.c16Smc`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { levelCrossFacts } from '../../ast/levelCross.js'
import { lexPine, translatePine } from '../../ast/pine.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../../objectColumns'
import { evaluateObjects } from '../../objectRuntime'

beforeAll(openDoor)
afterAll(closeDoor)

const HEAD = ['//@version=6', 'indicator("o")', 'bool show = input.bool(true, "Show")', 'ph = ta.pivothigh(high, 2, 2)', 'pl = ta.pivotlow(low, 2, 2)',
  'var float top = na', 'var int hits = 0']
const MARK = '    label.new(bar_index, top, "x")'
const SET = ['if not na(ph)', '    top := ph']
const HIT = ['if show and not na(top) and ta.crossover(close, top)', MARK, '    top := na']
const TAIL = ['plot(close)']
const LOOP = ['k__ = 0', 'for i__ = 0 to 1', '    k__ := k__ + i__']      // sends the whole script to the bar-by-bar engine
const WALKS = [[3, 400], [11, 400], [29, 260]]
const script = (...parts) => parts.flat().join('\n')
const marks = (live) => live.map((h) => [h.props.x, Math.round(h.props.y * 1e6) / 1e6])
const byRun = (src, bars) => { const r = paste(src, { bars }); expect(r.ok, r.reason).toBe(true); expect(r.def.compute.kind).toBe('runtime'); return marks(r.objects.live) }
/** What the fast lane draws, or null where it hands the drawing on. */
const byFormula = (src, bars) => {
  if (Object.keys(translatePine(src, { strict: true, objects: true }).objectDiagnostics.dropReasons || {}).length) return null
  const d = memberPaneDefinition({ source: src, id: 'u_level', name: 'level' })
  expect(d.ok, d.reason).toBe(true)
  const reader = objectReaderFor(d.definition, bars, { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, historyFromListing: true })
  return marks(evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: reader.readTime, readUnknown: reader.readUnknown }).live)
}

const ACCEPTED = {
  'the level cleared inside its own `if`': [SET, HIT],
  'the test bound to a name first': [SET, ['bos = show and not na(top) and ta.crossover(close, top)', 'if bos', MARK, '    top := na']],
  '`ta.crossunder` of the level and the price': [SET, ['if not na(top) and ta.crossunder(top, close)', MARK, '    top := na']],
  'a low, crossed under': [['if not na(pl)', '    top := pl'], ['if not na(top) and ta.crossunder(close, top)', MARK, '    top := na']],
  'a level never cleared': [SET, ['if not na(top) and ta.crossover(close, top)', MARK]],
  'the clearing under one more condition': [SET, ['bos = not na(top) and ta.crossover(close, top)', 'if bos and close > open', MARK, '    top := na']],
  'a level set to a price': [['if not na(ph)', '    top := high'], HIT],
}

describe('⭐ ENGINE 139 — a level taken away only where it is crossed', () => {
  for (const [name, parts] of Object.entries(ACCEPTED)) {
    it(`${name}: the fast lane serves it, and every bar is the bar-by-bar engine's`, () => {
      let fired = 0
      for (const [seed, n] of WALKS) {
        const bars = walk(seed, n)
        const run = byRun(script(HEAD, LOOP, ...parts, ['plot(k__)']), bars)
        expect(byFormula(script(HEAD, ...parts, TAIL), bars)).toEqual(run)
        fired += run.length
      }
      expect(fired).toBeGreaterThan(10)
    })
  }

  const same = (lines, cross = 'ta.crossover', level = 'top') => {
    const src = script(HEAD, lines, TAIL)
    const no = src.split('\n').findIndex((l) => l.includes(`${cross}(`)) + 1
    return levelCrossFacts(lexPine(src).tokens).same(no, cross, level)
  }
  it('CONTROL — the reader accepts the plain shape', () => expect(same([...SET, ...HIT])).toBe(true))
  it.each([
    ['cleared somewhere else too', [...SET, ...HIT, 'if dayofweek == dayofweek.monday', '    top := na']],
    ['set below the test: one bar back the call saw the older level', [...HIT, ...SET]],
    ['cleared at the top level', [...SET, ...HIT, 'top := close > open ? na : top']],
    ['cleared in the `else`', [...SET, 'if not na(top) and ta.crossover(close, top)', MARK, 'else', '    top := na']],
    ['cleared in a block inside the `if`', [...SET, 'if not na(top) and ta.crossover(close, top)', '    if close > open', '        top := na']],
    ['set to something that can be `na`', ['if close > open', '    top := ph', ...HIT]],
    ['set from a value written twice', ['float v = ph', 'v := close > open ? v : na', 'if not na(ph)', '    top := v', ...HIT]],
    ['the crossover is one side of an `or`', [...SET, 'if not na(top) and ta.crossover(close, top) or close > open', '    top := na']],
    ['the test goes on to the next line', [...SET, 'if not na(top) and ta.crossover(close, top)', '     or close > open', '    top := na']],
    ['the test stands inside a block', [...SET, 'if close > open', '    if not na(top) and ta.crossover(close, top)', '        top := na']],
    ['no `na` test of the level', [...SET, 'if show and ta.crossover(close, top)', '    top := na']],
    ['a second crossover of the level in the same test', [...SET, 'if not na(top) and ta.crossover(close, top) and ta.crossover(open, top)', '    top := na']],
    ['a compound write', [...SET, ...HIT, 'if close > open', '    top += 1']],
  ])('refused: %s', (_n, lines) => expect(same(lines)).toBe(false))
  it('refused: a two-sided `ta.cross`, a level born with a value, a `varip`, a name a function or a loop also uses', () => {
    expect(same([...SET, 'if not na(top) and ta.cross(close, top)', '    top := na'], 'ta.cross')).toBe(false)
    const other = (from, to) => { const src = script(HEAD, SET, HIT, TAIL).replace(from, to); return levelCrossFacts(lexPine(src).tokens).same(src.split('\n').findIndex((l) => l.includes('ta.crossover(')) + 1, 'ta.crossover', 'top') }
    expect(other('var float top = na', 'var float top = high')).toBe(false)
    expect(other('var float top = na', 'varip float top = na')).toBe(false)
    expect(other('var int hits = 0', 'var int hits = 0\nf(top) => top + 1')).toBe(false)
    expect(other('var int hits = 0', 'var int hits = 0\nfor top = 0 to 1\n    label.new(0, 0)')).toBe(false)
    expect(other('', '')).toBe(true)
  })
  it('…and that order matters: set to the close below the test, the drawing goes to the bar-by-bar engine', () => {
    const parts = [HIT, ['if not na(ph)', '    top := close']]
    expect(byFormula(script(HEAD, ...parts, TAIL), walk(3, 400))).toBe(null)
    expect(byRun(script(HEAD, LOOP, ...parts, ['plot(k__)']), walk(3, 400)).length).toBeGreaterThan(5)
  })
  it('refused where the rest of the left side changes from bar to bar: the drawing goes to the bar-by-bar engine', () => {
    const vary = [SET, ['if close > open and not na(top) and ta.crossover(close, top)', MARK, '    top := na']]
    expect(byFormula(script(HEAD, ...vary, TAIL), walk(3, 400))).toBe(null)
  })
})
