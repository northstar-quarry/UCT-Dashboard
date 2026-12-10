// E4 COMPARE (versionDiff.js): what differs between an earlier saved version and the current one, in the read-back's
// words. ⛔ The CONTROL comes first: two copies of one version (store bookkeeping aside) say "No differences", so every
// difference reported below is the documents', not the comparer's noise.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from './index'
import { versionDiff, lineDiff, lineHunks, NO_DIFFERENCES, OTHER_DETAILS, CALCULATION_CHANGED } from './versionDiff'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const C = 'uct.authoring.patch/1'
const GATE = { tf: 'D', symbol: 'AAPL' }
const ID = 'u_0123456789ab'
const stored = (version, outputs, name = 'Mine') => {
  const r = applyPatch(null, { contract: C, baseRevision: 0, assumptions: [], ops: [{ op: 'create', name,
    outputs: outputs.map(([key, src]) => ({ key, label: key, tree: P(src) })) }] }, { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return { ...r.definition, id: ID, version }
}
const clone = (x) => JSON.parse(JSON.stringify(x))

const V1 = stored(1, [['fast', 'ema(close, 10)'], ['slow', 'ema(close, 50)']])

describe('CONTROL: the same version twice', () => {
  it('says No differences, ignoring what the store and the dock keep for themselves', () => {
    const again = { ...clone(V1), version: 7, plots: V1.plots.map((p, i) => ({ ...p, uid: `p_${String(i).repeat(12)}` })),
      compute: { ...clone(V1.compute), rev: 9 } }
    const d = versionDiff(V1, again)
    expect(d.same).toBe(true)
    expect(NO_DIFFERENCES).toBe('No differences')
    expect([d.outputsAdded, d.outputsRemoved, d.settings, d.looks, d.other, d.script]).toEqual([[], [], [], [], [], null])
  })
})

describe('what differs', () => {
  it('outputs added and removed, each named by its own version', () => {
    const V2 = stored(2, [['fast', 'ema(close, 10)'], ['mid', 'sma(close, 30)']])
    const d = versionDiff(V1, V2)
    expect(d.same).toBe(false)
    expect(d.outputsAdded).toEqual(['SMA 30'])                 // the label the current version gives it
    expect(d.outputsRemoved).toEqual(['EMA 50'])
  })

  it('a setting that moved reads old -> new, and the calculation is not also called "changed"', () => {
    const V2 = stored(2, [['fast', 'ema(close, 20)'], ['slow', 'ema(close, 50)']])
    const d = versionDiff(V1, V2)
    expect(d.settings).toHaveLength(1)
    expect([d.settings[0].from, d.settings[0].to]).toEqual(['10', '20'])
    expect(d.settings[0].what).toBeTruthy()
    expect(d.other).not.toContain(CALCULATION_CHANGED)
    expect(d.outputsAdded).toEqual([])
  })

  it('a new formula shape says the calculation changed', () => {
    const V2 = stored(2, [['fast', 'sma(close, 10) - ema(close, 10)'], ['slow', 'ema(close, 50)']])
    expect(versionDiff(V1, V2).other).toContain(CALCULATION_CHANGED)
  })

  it('colours and styles, old -> new, in the read-back colour words, said once (not again as a setting)', () => {
    const V2 = clone(V1)
    const fast = V2.plots.find((p) => p.key === 'fast')
    expect(fast.color).toMatch(/^\$/)                          // the line reads its colour from an input
    const ref = fast.color.slice(1)
    V2.inputs = V2.inputs.map((s) => (s.key === ref ? { ...s, default: '#F23645' } : s))
    fast.width = 3; fast.style = 'histogram'
    const d = versionDiff(V1, V2)
    const by = Object.fromEntries(d.looks.map((l) => [l.what, l]))
    expect(Object.keys(by).sort()).toEqual(['EMA 10 colour', 'EMA 10 style', 'EMA 10 width'])
    expect(by['EMA 10 colour'].to).not.toBe(by['EMA 10 colour'].from)
    expect(by['EMA 10 colour'].to).not.toMatch(/^\$/)            // the colour itself, never the input's key
    expect(by['EMA 10 style']).toMatchObject({ from: 'line', to: 'histogram' })
    expect(by['EMA 10 width'].to).toBe('3')
    expect(d.settings).toEqual([])
  })

  it('declared inputs: a default that moved, one added, one removed', () => {
    const A = { ...clone(V1), inputs: [{ key: 'lvl', label: 'Level', default: 70 }, { key: 'old', label: 'Old one', default: 1 }] }
    const B = { ...clone(V1), inputs: [{ key: 'lvl', label: 'Level', default: 80 }, { key: 'neu', label: 'New one', default: 2 }] }
    const s = versionDiff(A, B).settings
    expect(s).toContainEqual({ what: 'Level', from: '70', to: '80' })
    expect(s).toContainEqual({ what: 'New one (new setting)', from: 'none', to: '2' })
    expect(s).toContainEqual({ what: 'Old one (setting removed)', from: '1', to: 'none' })
  })

  it('a difference nothing above names is still said, never "No differences"', () => {
    const V2 = { ...clone(V1), meta: { ...clone(V1.meta), description: 'now with a note' } }
    const d = versionDiff(V1, V2)
    expect(d.same).toBe(false)
    expect(d.other).toEqual([OTHER_DETAILS])
  })
})

describe('script versions: a line diff of the source', () => {
  const script = (version, source) => ({ id: ID, version, meta: { name: 'Pine one' }, compute: { kind: 'runtime', source },
    plots: [{ key: 'p0', label: 'Plot', style: 'line', color: '#2962FF', width: 1 }] })

  it('lines added and removed, the unchanged ones kept for context', () => {
    const a = '//@version=5\nindicator("x")\nlen = 14\nplot(ta.rsi(close, len))'
    const b = '//@version=5\nindicator("x")\nlen = 21\nplot(ta.rsi(close, len))\nhline(70)'
    const d = versionDiff(script(1, a), script(2, b))
    expect(d.script).toMatchObject({ lane: 'pine', added: 2, removed: 1 })
    expect(d.script.ops.filter((o) => o.op !== 'same').map((o) => `${o.op}:${o.text}`)).toEqual(['del:len = 14', 'add:len = 21', 'add:hline(70)'])
    expect(d.other).toEqual([])
  })

  it('CONTROL: the same script says No differences', () => {
    const src = '//@version=5\nindicator("x")\nplot(close)'
    expect(versionDiff(script(1, src), script(2, src)).same).toBe(true)
  })

  it('lineDiff aligns a middle edit and lineHunks folds the long unchanged runs', () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    const b = a.replace('l10', 'L10')
    const ops = lineDiff(a, b)
    expect(ops.filter((o) => o.op === 'del')).toEqual([{ op: 'del', text: 'l10', a: 11 }])
    expect(ops.filter((o) => o.op === 'add')).toEqual([{ op: 'add', text: 'L10', b: 11 }])
    const h = lineHunks(ops, 2)
    expect(h[0]).toEqual({ op: 'gap', count: 8 })
    expect(h[h.length - 1]).toEqual({ op: 'gap', count: 7 })
    expect(h.filter((x) => x.op === 'same')).toHaveLength(4)
  })
})
