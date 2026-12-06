// coverage-b item 4a (2026-12-06): three ways a call site that FIXES a value was not allowed to, each refused as
// `runtime:history-dynamic-offset` (the most frequent first wall in the census). Each case is red on master and
// each fix is its own mutant: revert one and exactly its case goes red.
import { describe, expect, it } from 'vitest'
import { buildRuntimeIr, unpersistFixedVarInputs } from './pineRuntimeFrontend.js'

const ir = (lines) => buildRuntimeIr(lines.join('\n'), { newestBarIsForming: false })
const guardOf = (r) => (r && r.refusal ? r.refusal.guard : null)

describe('a call site fixes what the definition could not', () => {
  it('a held definition with a `T[] name` parameter is specialised at its call (smc-structures findFVGs)', () => {
    const r = ir(['//@version=5', 'indicator("a1")', 'type B', '    float v = 0',
      'valid(tf) =>', '    n2 = timeframe.in_seconds(tf)', '    n2 > 0',
      'f(string tf, B[] bs) =>', '    valid(tf) ? close : open',
      'var B[] arr = array.new<B>()', 'plot(f("D", arr))'])
    expect(guardOf(r)).toBe(null)
    expect(r.ok).toBe(true)
  })

  it('a top-level `var x = input.*()` never reassigned is a simple value (strength-of-divergence ppLength)', () => {
    const r = ir(['//@version=5', 'indicator("a2")', 'var len = input.int(4, "len")',
      'f(float s, simple int n) =>', '    ta.pivothigh(s, n, n)', 'plot(f(close, len))'])
    expect(guardOf(r)).toBe(null)
    expect(r.ok).toBe(true)
  })

  it('CONTROL: a `var` input the script reassigns stays persistent', () => {
    const r = ir(['//@version=5', 'indicator("a2c")', 'var len = input.int(4, "len")',
      'if bar_index > 10', '    len := 5',
      'f(float s, simple int n) =>', '    ta.pivothigh(s, n, n)', 'plot(f(close, len))'])
    expect(r.ok).toBe(false)
    expect(guardOf(r)).toBe('runtime:history-dynamic-offset')
  })

  it('unpersistFixedVarInputs drops `var` only from a never-written top-level input', () => {
    const tok = (value, kind = 'ident') => ({ kind, value })
    const decl = (name) => ({ header: [tok('var'), tok(name), tok('=', 'punct'), tok('input.int'), tok('(', 'punct'),
      tok('4', 'number'), tok(')', 'punct')] })
    const stmts = [decl('a'), decl('b'), { header: [tok('b'), tok(':=', 'punct'), tok('1', 'number')] }]
    expect([...unpersistFixedVarInputs(stmts)]).toEqual(['a'])
    expect(stmts[0].header[0].value).toBe('a')
    expect(stmts[1].header[0].value).toBe('var')
  })

  it('a `series string` parameter given a fixed text is fixed for that call (TradingView/ta/10 checkLTF)', () => {
    const r = ir(['//@version=5', 'indicator("a3")',
      'g(series string ltf) =>', '    timeframe.in_seconds(ltf) > 0 ? close : open',
      'f(series string ltf) =>', '    g(ltf)',
      'tf = input.timeframe("60", "tf")', 'plot(f(tf))'])
    expect(guardOf(r)).toBe(null)
    expect(r.ok).toBe(true)
  })
})
