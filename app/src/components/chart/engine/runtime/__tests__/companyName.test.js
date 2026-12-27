// ─── ⭐⭐ `syminfo.description` — THE COMPANY NAME (2026-12-27) ─────────────────────────────
//
// It was refused by name: free text that differs between vendors. A script that prints it in a table was refused whole for
// one label. It is now the name UCT's own ticker metadata holds for the chart's symbol, always tagged as ours and always
// said by the door; a symbol with no name, and another symbol's name, still refuse.
import { describe, it, expect } from 'vitest'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { columnErrors } from '../../nativeRegistry'
import { computeRuntimeColumns } from '../runtimeColumns'
import { symbolConstants, symbolConstsWithin, symbolSubstitutions } from '../../ast/bind'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100 + i, v: 1000 }))
const AAPL = { ticker: 'AAPL', exchange: 'NASDAQ', securityType: 'Stock', description: 'Apple Inc.' }
let n = 0
function run(body, symbol, id = `rt-name-${n += 1}`, held = null) {
  const source = `//@version=6\nindicator("x")\n${body}\n`
  const doc = held || { id, meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: `runtime:${id}`, outputs: { a: 0 }, source } }
  let t = 0
  try {
    const cols = computeRuntimeColumns(doc, BARS, { tf: 'D', symbol, newestBarIsForming: false, historyFromListing: true },
      { incremental: held !== null, budgetMs: 1e9, now: () => (t += 1) })
    return { last: cols.a[cols.a.length - 1], err: (columnErrors(cols) || {}).a }
  } catch (e) { return { last: undefined, err: e } }
}
const said = (r) => String(r.err && (r.err.message || r.err.reason || r.err))

describe('the company name', () => {
  it('is the name UCT holds for the chart\'s symbol, on the run', () => {
    expect(run('plot(str.length(syminfo.description))', AAPL).last).toBe(10)
    expect(run('plot(str.contains(str.lower(syminfo.description), "apple") ? 7 : 3)', AAPL).last).toBe(7)
    expect(run('plot(str.contains(str.lower(syminfo.description), "perp") ? 7 : 3)', AAPL).last).toBe(3)
  })
  it('a request of the chart\'s own symbol reads the same name', () => {
    expect(run('f() => str.length(syminfo.description)\nplot(request.security(syminfo.tickerid, "D", f()))', AAPL).last).toBe(10)
  })
  it('one script, one id, two names: the second chart never reads the first one\'s run', () => {
    const held = { id: 'rt-name-same', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:rt-name-same', outputs: { a: 0 },
      source: '//@version=6\nindicator("x")\nplot(str.length(syminfo.description))\n' } }
    expect(run('', AAPL, '', held).last).toBe(10)
    expect(run('', { ...AAPL, description: 'Apple' }, '', held).last).toBe(5)
  })
  it('a symbol UCT holds no name for refuses by name, never blank or a guess', () => {
    const r = run('plot(str.length(syminfo.description))', { ...AAPL, description: null })
    expect(r.last === undefined || Number.isNaN(r.last)).toBe(true)
    expect(said(r)).toMatch(/syminfo\.description/)
  })
  it('handed to a function that never reads it, a missing name stops nothing', () => {
    const r = run('f(x, d) => x * 2\nplot(f(close, syminfo.description))', { ...AAPL, description: null })
    expect(r.last).toBe(BARS[BARS.length - 1].c * 2)
  })
  it('another symbol\'s name is not the chart\'s: refused by name', () => {
    const r = run('f() => str.length(syminfo.description)\nplot(request.security("NASDAQ:MSFT", "D", f()))', AAPL)
    expect(r.last === undefined || Number.isNaN(r.last)).toBe(true)
    expect(said(r)).toMatch(/syminfo\.description/)
    // the page's fold swaps the whole symbol inside such a read, so the chart's name is not there to be used
    const inside = symbolConstsWithin(symbolConstants(AAPL), 'MSFT')
    expect(symbolConstants(AAPL)['syminfo.description']).toBe('Apple Inc.')
    expect(inside['syminfo.ticker']).toBe('MSFT')
    expect(inside['syminfo.description']).toBeUndefined()
  })
  it('is always tagged as ours, and the door says so in words about a name', () => {
    expect(symbolSubstitutions(AAPL).map((s) => s.name)).toEqual(['syminfo.description'])
    const b = memberPaneDefinition({ source: '//@version=6\nindicator("x")\nplot(str.length(syminfo.description))\nplot(close)\n' })
    expect(b.ok, b.reason).toBe(true)
    const note = b.notes.map((x) => (typeof x === 'string' ? x : x.note)).filter((x) => /company name/.test(x))
    expect(note).toHaveLength(1)
    expect(note[0]).not.toMatch(/classification/)
  })
})
