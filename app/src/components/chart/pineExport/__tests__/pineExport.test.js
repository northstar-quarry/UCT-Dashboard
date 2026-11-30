// @vitest-environment node
// app/src/components/chart/pineExport/__tests__/pineExport.test.js
//
// ─── G13: the translator table, refusals by name, and the script's shape ───────────────────────
import { describe, it, expect } from 'vitest'
import {
  exportPine, CALL_TABLE, REFUSED_CALLS, OP_TABLE, HELPERS, NODE_TABLE, REFUSED_NODES, floatLit, strLit, parseColour, colourLit,
} from '../pineExport'
import { TABLE, NODE_TYPES } from '../../engine/ast/parse'
import HOUSE from '../../house/houseIndicators.json'

const stored = (d) => JSON.parse(JSON.stringify(d))
const house = (slug) => stored(HOUSE.indicators.find((h) => h.slug === slug).definition)
const num = (value) => ({ type: 'num', value })
const ser = (name) => ({ type: 'series', name })
const doc = (ast, extra = {}) => stored({
  schemaVersion: 1, id: 'u_t', version: 1, compute: { kind: 'ast', ast }, meta: { name: 'T' },
  placement: { target: 'pane' }, inputs: [], plots: [{ key: 'v', label: 'v', style: 'line', color: '#2962FF' }], ...extra,
})

describe('the translator table covers the whole formula grammar', () => {
  it('every function of the closed table is either translated or refused by name, never both', () => {
    const names = Object.keys(TABLE.functions)
    for (const n of names) expect(own(CALL_TABLE, n) !== own(REFUSED_CALLS, n), n).toBe(true)
    for (const n of [...Object.keys(CALL_TABLE), ...Object.keys(REFUSED_CALLS)]) expect(names, n).toContain(n)
  })
  it('every operator of the closed table has a row', () => {
    expect(Object.keys(OP_TABLE).sort()).toEqual(Object.keys(TABLE.operators).sort())
  })
  it('every node type of the grammar has a row', () => {
    for (const t of NODE_TYPES) expect(NODE_TABLE[t], t).toBeTruthy()
  })
  it('every helper a row names exists', () => {
    for (const row of Object.values(CALL_TABLE)) for (const h of row.helpers || []) expect(HELPERS[h], h).toBeTruthy()
    for (const row of Object.values(OP_TABLE)) for (const h of [row.helper, row.semantics2].filter(Boolean)) expect(HELPERS[h], h).toBeTruthy()
  })
})
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

describe('refusals name the node and why', () => {
  const cases = [
    ['a running value', { type: 'call', name: 'accum', args: [ser('close'), ser('close'), num(10)] }, '`accum`', 'running value'],
    ['another symbol', { type: 'sym', value: 'SPY', args: [ser('close')] }, '`SPY`', 'another symbol'],
    ['a UCT snapshot read', ser('market_cap'), '`market_cap`', 'UCT data read'],
    ['the bar clock', ser('dayofweek'), '`dayofweek`', 'clock'],
    ['a forming period', { type: 'tf_live', value: 'W', args: [ser('close')] }, 'a `tf_live` node', 'forming'],
    ['a quarter', { type: 'tf', value: 'Q', args: [ser('close')] }, 'timeframe `Q`', 'week'],
    ['a pivot', { type: 'call', name: 'pivothigh', args: [ser('high'), num(5), num(5)] }, '`pivothigh`', 'confirmed'],
    ['ADX', { type: 'call', name: 'adx', args: [ser('high'), ser('low'), ser('close'), num(14)] }, '`adx`', 'ta.dmi'],
    ['RSI of a computed series', { type: 'call', name: 'rsi', args: [{ type: 'op', name: '/', args: [ser('close'), ser('open')] }, num(14)] }, '`rsi`', 'bar\'s own fields'],
    ['a Hull average of a computed series', { type: 'call', name: 'hma', args: [{ type: 'op', name: '-', args: [ser('close'), ser('open')] }, num(9)] }, '`hma`', 'bar\'s own fields'],
    ['a tie over a computed source', { type: 'call', name: 'highestbars', args: [{ type: 'call', name: 'round', args: [ser('close')] }, num(10)] }, '`highestbars`', 'tie'],
  ]
  for (const [label, ast, node, word] of cases) {
    it(label, () => {
      const r = exportPine(doc(ast))
      expect(r.ok).toBe(false)
      expect(r.refusals[0].node).toBe(node)
      expect(r.refusals[0].why).toContain(word)
      expect(r.sentence).toContain(node)
    })
  }
  it('a UCT data family read through `sym` is named as UCT data', () => {
    const r = exportPine(doc({ type: 'sym', value: 'MY:TRADES', args: [ser('close')] }))
    expect(r.ok).toBe(false)
    expect(r.refusals[0].why).toContain('member series')
  })
  it('a Pine import is not re-exported: its own source is the script', () => {
    const d = doc(ser('close'))
    d.meta.recurrenceOrigin = 'pine'
    expect(exportPine(d).refusals[0].why).toContain('Pine script')
    expect(exportPine({ ...d, compute: { kind: 'runtime', source: 'x' } }).refusals[0].why).toContain('Pine script')
  })
  it('a native indicator has no Pine form', () => {
    expect(exportPine({ ...doc(ser('close')), compute: { kind: 'native', fn: 'x' } }).ok).toBe(false)
  })
  it('the drawing program is refused whole, and a partial export lists it as left out', () => {
    for (const slug of ['average_daily_range', 'previous_week_high_low']) {
      const whole = exportPine(house(slug))
      expect(whole.ok, slug).toBe(false)
      expect(whole.script, slug).toBeUndefined()
      expect(whole.refusals.map((r) => r.part), slug).toContain('the drawings')
    }
  })
})

describe('a partial export lists every part it leaves out, in the header', () => {
  it('previous week high / low: the end labels and the drawings', () => {
    const r = exportPine(house('previous_week_high_low'), { partial: true })
    expect(r.ok).toBe(true)
    const parts = r.dropped.map((d) => d.part)
    expect(parts).toContain('the drawings')
    expect(parts.filter((p) => p.startsWith('the end label'))).toHaveLength(2)
    expect(r.script).toContain('// PARTIAL EXPORT. Left out:')
    for (const d of r.dropped) expect(r.script).toContain(`//   - ${d.part}: `)
  })
  it('a value label on a marker', () => {
    const r = exportPine(house('highest_volume_day_52_weeks'), { partial: true })
    expect(r.ok).toBe(true)
    expect(r.dropped.map((d) => d.part)).toEqual(['the value label of the plot "52-week volume high"'])
  })
  it('a partial export with nothing left to draw is refused', () => {
    const r = exportPine(doc({ type: 'call', name: 'cum', args: [ser('volume')] }), { partial: true })
    expect(r.ok).toBe(false)
  })
  it('a whole export never leaves anything out', () => {
    for (const h of HOUSE.indicators) {
      const r = exportPine(stored(h.definition))
      if (r.ok) {
        expect(r.dropped, h.slug).toEqual([])
        expect(r.script, h.slug).not.toContain('PARTIAL EXPORT')
      }
    }
  })
})

describe('the script', () => {
  it('ATR Extension: v6, a pane, its settings as inputs with the same defaults, the palette and the guide lines', () => {
    const r = exportPine(house('atr_extension'))
    expect(r.ok).toBe(true)
    const s = r.script
    expect(s.startsWith('//@version=6\n')).toBe(true)
    expect(s).toContain('indicator("ATR Extension", shorttitle = "ATR Extensio", overlay = false)')
    expect(s).toMatch(/= input\.int\(50, "[^"]+", minval = 1\)/)
    expect(s).toMatch(/= input\.int\(14, "[^"]+", minval = 1\)/)
    expect(s).toMatch(/= input\.float\(7\.0, "[^"]+", minval = 0\)/)
    expect(s).toContain('in_color = input.color(#C9A84C, "Color")')
    expect(s).toContain('in_lineWidth = input.int(1, "Line width", minval = 1, maxval = 10)')
    expect(s).toContain('uct_is(o_ext_cs, 0) ? #F23645 : uct_is(o_ext_cs, 1) ? #FF9800 : uct_is(o_ext_cs, 2) ? #2962FF : in_color')
    expect(s).toContain('hline(7.0, "Levels 7", color = color.new(#FFFFFF, 88), linestyle = hline.style_dashed, linewidth = 1)')
    expect(s).toContain('ta.rma(uct_true_range(high, low, close), ')
    expect(s).not.toContain('—')
  })
  it('markers become plotshape where the value is above zero; a hidden helper is not plotted', () => {
    const s = exportPine(house('distribution_day_count')).script
    expect(s).toContain('plotshape(uct_mark(o_isDD), ')
    expect(s).toContain('style = shape.circle, location = location.abovebar')
    expect(s).toContain('uct_mark(float x) => not na(x) and math.sign(x) == 1')
  })
  it('a price overlay; a paint becomes bgcolor / barcolor', () => {
    const s = exportPine(house('tight_weekly_closes')).script
    expect(s).toContain('overlay = true')
    expect(s).toContain('bgcolor((na(o_tight) ? na : uct_on(o_tight) ? color.new(#FFEB3B, 80) : na), title = "Signal background")')
    const b = exportPine(house('inside_outside_bars')).script
    expect(b).toContain('barcolor((uct_is(o_candles_cs, 0) ? #787B86 : uct_is(o_candles_cs, 1) ? #9C27B0 : na), title = "Candle states")')
  })
  it('a weekly read is the previous closed week, through request.security with look-ahead', () => {
    const s = exportPine(house('percent_distance_from_10_week_ma')).script
    expect(s).toMatch(/request\.security\(syminfo\.tickerid, "W", uct_tf1\(\)\[1\], lookahead = barmerge\.lookahead_on\)/)
  })
  it('the same subexpression is computed once', () => {
    const s = exportPine(house('atr_extension')).script
    expect(s.match(/ta\.sma\(close, /g)).toHaveLength(1)
  })
  it('a semantics 2 document compares with the unknown-propagating helpers', () => {
    const d = doc({ type: 'op', name: '>', args: [ser('close'), ser('open')] })
    d.meta.semantics = 2
    expect(exportPine(d).script).toContain('uct_gt2(close, open)')
    expect(exportPine(doc({ type: 'op', name: '>', args: [ser('close'), ser('open')] })).script).toContain('uct_gt(close, open)')
  })
  it('the CHECK form plots each computed column plainly, in plot order', () => {
    const r = exportPine(house('atr_extension'), { check: true })
    expect(r.script).toContain('plot(o_ext, "ext")')
    expect(r.script).toContain('plot(o_ext_cs, "ext_cs")')
    expect(r.script).not.toContain('hline(')
  })
})

describe('literals', () => {
  it('floats are always written as floats', () => {
    expect(floatLit(50)).toBe('50.0')
    expect(floatLit(0.998)).toBe('0.998')
    expect(floatLit(1e21)).toBe('1e21')
    expect(floatLit(-3)).toBe('(-3.0)')
  })
  it('strings carry no em dash and escape quotes', () => {
    expect(strLit('a — "b"')).toBe('"a - \\"b\\""')
  })
  it('colours', () => {
    expect(colourLit(parseColour('#c9a84c'))).toBe('#C9A84C')
    expect(colourLit(parseColour('rgba(255,255,255,0.12)'))).toBe('color.new(#FFFFFF, 88)')
    expect(colourLit(parseColour('transparent'))).toBe('na')
    expect(parseColour('not a colour')).toBe(null)
  })
})
