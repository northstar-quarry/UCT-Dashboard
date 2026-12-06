// coverage-b (2026-12-06): a function's parameter list is `[qualifier] [type] name`, so a word followed directly by
// another word is a qualifier or a type, never a parameter. Before this fix only the built-in TYPE_WORDS were skipped,
// so a user type (`T t`) or a library's type (`tl.Trendline this`) was counted as a name and the call refused as
// `pine:arity` for an arity nobody wrote (HoanGhetti SimpleTrendlines importers, volume-suite-by-leviathan).
import { describe, expect, it } from 'vitest'
import { functionParams, translatePine } from './pine.js'

const src = (sig) => ['//@version=5', 'indicator("a")', 'type T', '    float x = 1',
  `f(${sig}) =>`, '    p * 2', 'plot(f(T.new(), close))'].join('\n')

describe('function parameter arity with user-defined types', () => {
  it.each(['T t, float p', 'simple T t, float p'])('a user type is a type, not a parameter: f(%s)', (sig) => {
    const r = translatePine(src(sig), { strict: true })
    expect(r.refusal && r.refusal.message).toBeFalsy()
    expect(r.ok).toBe(true)
  })

  it('reads two names from `T t, float p` (MUTANT: counting `T` as a name reads three)', () => {
    const id = (value) => ({ kind: 'ident', value })
    const pu = (value) => ({ kind: 'punct', value })
    const toks = [id('f'), pu('('), id('T'), id('t'), pu(','), id('float'), id('p'), pu(')'), pu('=>')]
    expect(functionParams(toks, 8)).toEqual(['t', 'p'])
  })

  it('CONTROL: a real arity mismatch is still refused', () => {
    const bad = src('T t, float p').replace('plot(f(T.new(), close))', 'plot(f(T.new(), close, close))')
    const r = translatePine(bad, { strict: true })
    expect(r.ok).toBe(false)
  })
})
