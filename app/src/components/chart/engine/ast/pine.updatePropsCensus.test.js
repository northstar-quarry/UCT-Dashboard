// ⭐ (2026-12-08) — census `update:props`: two setter value shapes the object door
// dropped, each the SOLE blocker of a measured script. Fixtures are synthetic.
//   1. a BAR coordinate halfway between two getters: `(get_left + get_right) / 2`
//      (`stateArith` read only `+` / `-`).
//   2. a price fed by `ta.stdev(x, n, true)` — the optional `biased` argument was
//      refused `pine:arity`, so every setter that read the value dropped.
import { describe, it, expect } from 'vitest'
import { translatePine } from './pine.js'

const NL = String.fromCharCode(10)
const drops = (src) => {
  const t = translatePine(src, { strict: true })
  return { t, dr: (t.objectDiagnostics && t.objectDiagnostics.dropReasons) || {} }
}
const updatesOf = (t) => ((t.objects && t.objects.ops) || []).filter((o) => o.k === 'update')

describe('update:props — getter midpoint as a bar coordinate', () => {
  const src = (expr) => ['//@version=6', 'indicator("m", overlay = true)',
    'var box bx = box.new(bar_index, high, bar_index + 1, low)',
    'var label lb = label.new(bar_index, high, "r")',
    'box.set_right(bx, bar_index + 1)',
    `label.set_x(lb, ${expr})`,
    'label.set_y(lb, box.get_top(bx))'].join(NL)

  it('reads (left + right) / 2 as a truncated op over the two getters', () => {
    const { t, dr } = drops(src('(box.get_left(bx) + box.get_right(bx)) / 2'))
    expect(dr['update:props'], JSON.stringify(dr)).toBeUndefined()
    const setX = updatesOf(t).find((o) => o.props && o.props.x)
    expect(setX, JSON.stringify(t.objects && t.objects.ops)).toBeTruthy()
    expect(setX.props.x.v).toBe('op')
    expect(setX.props.x.op).toBe('trunc')
    expect(setX.props.x.args[0].op).toBe('/')
  })

  it('reads a getter scaled by a literal (`*`)', () => {
    const { dr } = drops(src('box.get_left(bx) * 1 + 2'))
    expect(dr['update:props'], JSON.stringify(dr)).toBeUndefined()
  })
})

describe('update:props — ta.stdev with its biased argument', () => {
  const src = (biased) => ['//@version=6', 'indicator("s", overlay = true)',
    `v = ta.stdev(close / close[1], 20${biased === undefined ? '' : `, ${biased}`})`,
    'var label lb = label.new(bar_index, close, "v")',
    'label.set_x(lb, bar_index)',
    'label.set_y(lb, close + v)'].join(NL)

  it('biased = true is the two-argument call', () => {
    const a = drops(src('true'))
    const b = drops(src(undefined))
    expect(a.dr['update:props'], JSON.stringify(a.dr)).toBeUndefined()
    expect(a.t.ok).toBe(b.t.ok)
    expect(JSON.stringify(updatesOf(a.t))).toBe(JSON.stringify(updatesOf(b.t)))
  })

  it('biased = false (the sample deviation) is still refused, never read as the biased one', () => {
    const { dr } = drops(src('false'))
    expect(dr['update:props'], JSON.stringify(dr)).toBe(1)
  })
})
