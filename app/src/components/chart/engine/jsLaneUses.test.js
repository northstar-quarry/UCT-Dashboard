// app/src/components/chart/engine/jsLaneUses.test.js
//
// ⭐⭐ (2026-12-29) A PROGRAM USES A SAVED INDICATOR. Held to the REAL sandbox and the registry's own compute:
//   U1 the declaration, as the prelude reads it (a list, a map of shorter names, an output), and what it refuses
//   U2 `bar.use(name)` is the column the host hands under `use:<name>`; null on a run handed none; undeclared is an error
//   U3 the stored document carries the resolved copies (`compute.uses`), and the schema holds their shape
//   U4 the chart computes each copy with the FORMULA lane and the program reads those numbers
//   U5 a copy the formula lane refuses refuses the run, naming the indicator; one still gathering holds it
//   U6 the lookup: the server's copies, its refusal sentence, and a lookup that could not be made (asked again)
//   U7 the check resolves the names and its answer carries the copies; a refused name is the program's error
//   U8 a saved PROGRAM is used the same way: its copy is its text and settings, run by the script lane on these bars
//   U9 a used program may read other symbols, timeframes and UCT data: its copy carries them, its user lists them
//   U10 a used program may itself use saved indicators: its copy carries the copies it was saved with, three layers deep
//   U11 a used program whose symbol is a setting is read at the choice it was saved with
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import * as shipped from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, scriptSupplyFor, forgetScriptSandboxForTests } from './scriptColumns'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript, checkJs } from '../builder/authoring/jsScriptAnswer'
import { scriptUsesOf, definitionOfUse, keyOfUse, nameOfUse, usesShapeError, semanticsOfUse, MAX_USES, MAX_USE_NAME, MAX_COPY_SOURCE,
  isProgramCopy, columnOfUse, settingsOfUse, readsOfUse, withCopyReads, READ_KINDS, MAX_COPY_READS, usesOfUse, MAX_USE_DEPTH } from './jsLane/scriptUses.js'
import { symTickersOf, isPineOriginDoc, financialNeeded } from './otherSymbols.js'
import { HOST_PENDING_KEY } from './hostLaneAsync.js'
import { FINANCIAL_KEY } from './pineFinancial'
import { resolveUses, forgetResolvedUses, askedOf, heldUsableIndicators, USES_GUARD, USES_UNREACHABLE, USES_ROUTE } from '../builder/authoring/usedIndicators.js'
import { validateDefinition } from './defSchema'
import { columnErrors } from './astColumns.js'
import './jsLane/install.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100 + i, h: 103 + i, l: 99 + i, c: 101 + (i % 7) * 2 + i, v: 1000 + i }))
const CTX = { sym: 'AAPL', tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false }
const SMA3 = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 3 }] }
const PIN = { alias: 'avg', def_id: 'u_0123456789ab', version: 4, output: 'value', name: 'Slow average', tree_hash: 'sha256:pinned', tree: SMA3 }
const PROGRAM = `indicator({
  name: 'Above my average', pane: 'own',
  uses: { avg: 'Slow average' },
  outputs: { gap: { type: 'line' }, avg: { type: 'line' } },
  compute(bar) {
    const a = bar.use('avg')
    return { gap: a === null ? null : bar.close - a, avg: a }
  },
})`
const wrap = (decl, body = 'return { x: 1 }') => `indicator({ ${decl} outputs: { x: {} }, compute(bar) { ${body} } })`

let Q
const metaOf = (source) => runScript(Q, source, { bars: BARS.slice(-2), data: {} }).meta
const defOf = (source, uses = [PIN], id = 'u_usesprogram01') => definitionFromScript({ source }, { ...metaOf(source), usesResolved: uses }, { id })
const sma3At = (i) => (i < 2 ? null : (BARS[i].c + BARS[i - 1].c + BARS[i - 2].c) / 3)

beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => { resetScriptColumns(); forgetResolvedUses() })
afterEach(() => { vi.unstubAllGlobals() })

describe('U1 the declaration', () => {
  it('a list of names, a map of shorter names, and one output of an indicator', () => {
    expect(metaOf(wrap("uses: ['Slow average', ' Gap from average '],")).uses).toEqual([
      { alias: 'Slow average', name: 'Slow average', output: null }, { alias: 'Gap from average', name: 'Gap from average', output: null }])
    expect(metaOf(wrap("uses: { avg: 'Slow average', sig: { indicator: 'My MACD', output: 'signal' } },")).uses).toEqual([
      { alias: 'avg', name: 'Slow average', output: null }, { alias: 'sig', name: 'My MACD', output: 'signal' }])
  })

  it('a program that uses none declares none (its answer has no such field)', () => {
    expect('uses' in metaOf(wrap(''))).toBe(false)
  })

  it('refuses a shape it cannot read, a name twice, and more than it holds', () => {
    for (const bad of ["uses: 'Slow average',", 'uses: [7],', "uses: { avg: '' },", 'uses: { avg: { output: \'x\' } },', `uses: ['${'n'.repeat(MAX_USE_NAME + 1)}'],`]) {
      expect(() => metaOf(wrap(bad)), bad).toThrow(/uses names your saved indicators/)
    }
    expect(() => metaOf(wrap("uses: ['A', 'A'],"))).toThrow(/names 'A' twice/)
    const many = Array.from({ length: MAX_USES + 1 }, (_, i) => `'N${i}'`).join(', ')
    expect(() => metaOf(wrap(`uses: [${many}],`))).toThrow(new RegExp(`at most ${MAX_USES} saved indicators, not ${MAX_USES + 1}`))
    expect(metaOf(wrap(`uses: [${Array.from({ length: MAX_USES }, (_, i) => `'N${i}'`).join(', ')}],`)).uses).toHaveLength(MAX_USES)
  })
})

describe('U2 bar.use', () => {
  it('reads the column handed under use:<name>, bar by bar', () => {
    const col = BARS.map((_, i) => (i % 5 === 0 ? null : i * 1.5))
    const r = runScript(Q, PROGRAM, { bars: BARS, data: { [keyOfUse('avg')]: col } })
    expect(Array.from(r.columns.avg, (v) => (Number.isFinite(v) ? v : null))).toEqual(col)
    expect(r.columns.gap[7]).toBeCloseTo(BARS[7].c - 10.5, 9)
  })

  it('is null on every bar of a run handed nothing (a check run), and never another name\'s column', () => {
    const r = runScript(Q, PROGRAM, { bars: BARS, data: { 'use:other': BARS.map(() => 5), avg: BARS.map(() => 9) } })
    expect(Array.from(r.columns.avg).every((v) => !Number.isFinite(v))).toBe(true)
  })

  it('a name the program did not declare is its error', () => {
    expect(() => runScript(Q, wrap("uses: ['A'],", "return { x: bar.use('B') }"), { bars: BARS, data: {} })).toThrow(/bar\.use\('B'\) is not declared in the indicator's uses list/)
    expect(() => runScript(Q, wrap('', "return { x: bar.use('A') }"), { bars: BARS, data: {} })).toThrow(/not declared in the indicator's uses list/)
  })
})

describe('U3 the stored document', () => {
  it('carries the resolved copies beside the source, and is a valid definition', () => {
    const def = defOf(PROGRAM)
    expect(def.compute.uses).toEqual([PIN])
    expect(scriptUsesOf(def)).toEqual([PIN])
    expect(validateDefinition(def).errors || []).toEqual([])
  })

  it('a program that uses none is stored without the field, byte for byte as before', () => {
    const def = defOf(wrap(''), [])
    expect('uses' in def.compute).toBe(false)
    expect(scriptUsesOf(def)).toEqual([])
    expect(scriptUsesOf({ compute: { kind: 'ast', uses: [PIN] } })).toEqual([])          // only a program's
  })

  it('copies that are not well formed are never stored, and the schema says which part is wrong', () => {
    expect('uses' in defOf(PROGRAM, [{ ...PIN, tree: null }]).compute).toBe(false)
    expect(usesShapeError(undefined)).toBe(null)
    expect(usesShapeError([PIN])).toBe(null)
    expect(usesShapeError({})).toMatch(/at most 8 saved indicators/)
    expect(usesShapeError(Array.from({ length: MAX_USES + 1 }, (_, i) => ({ ...PIN, alias: `a${i}` })))).toMatch(/at most 8/)
    expect(usesShapeError([PIN, { ...PIN }])).toMatch(/its own name/)
    expect(usesShapeError([{ ...PIN, version: '4' }])).toMatch(/which saved indicator, version and output/)
    expect(usesShapeError([{ ...PIN, tree_hash: '' }])).toMatch(/carries no formula tree/)
    const bad = defOf(PROGRAM)
    bad.compute.uses = [{ ...PIN, tree: 'sma' }]
    expect((validateDefinition(bad).errors || []).join(' ')).toMatch(/compute\.uses: avg carries no formula tree/)
  })

  it('a copy is an ordinary one-plot formula document, named as the member named the indicator', () => {
    const d = definitionOfUse({ id: 'u_x' }, PIN)
    expect(d.compute).toMatchObject({ kind: 'ast', ast: SMA3 })
    expect(d.plots).toEqual([{ key: 'v', label: 'Slow average', style: 'line', role: 'primary' }])
    expect(nameOfUse({ alias: 'avg' })).toBe('avg')
    expect(definitionOfUse({ id: 'u_x' }, { ...PIN, tree_hash: 'sha256:other' }).compute.fn).not.toBe(d.compute.fn)   // an updated copy is a new function
  })
})

describe('U4 the chart computes the copy with the formula lane', () => {
  it('the program reads the saved indicator\'s own numbers on these bars', () => {
    const def = defOf(PROGRAM)
    const reg = { ...shipped, getDefinition: (id) => (id === def.id ? def : shipped.getDefinition(id)) }
    const cols = reg.computeFor(def, BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    for (const i of [0, 1, 2, 10, 39]) {
      const want = sma3At(i)
      if (want === null) expect(Number.isFinite(cols.avg[i])).toBe(false)
      else { expect(cols.avg[i]).toBeCloseTo(want, 9); expect(cols.gap[i]).toBeCloseTo(BARS[i].c - want, 9) }
    }
  })

  it('the supply hands the copy under its key, beside nothing else', () => {
    const supplied = scriptSupplyFor(defOf(PROGRAM), BARS, {}, CTX, shipped.computeFor)
    expect(Object.keys(supplied.data)).toEqual([keyOfUse('avg')])
    expect(supplied.data[keyOfUse('avg')][10]).toBeCloseTo(sma3At(10), 9)
    expect(supplied.data[keyOfUse('avg')][0]).toBe(null)
    // CONTROL: the same program with no copy stored is handed none, and reads null
    expect(scriptSupplyFor(defOf(PROGRAM, []), BARS, {}, CTX, shipped.computeFor).data).toEqual({})
  })

  it('a different copy is a different run (the pinned maths is what is drawn)', () => {
    const sma5 = { ...PIN, tree_hash: 'sha256:five', tree: { ...SMA3, args: [SMA3.args[0], { type: 'num', value: 5 }] } }
    const a = shipped.computeFor(defOf(PROGRAM), BARS, {}, CTX)
    const b = shipped.computeFor(defOf(PROGRAM, [sma5]), BARS, {}, CTX)
    expect(a.avg[20]).toBeCloseTo(sma3At(20), 9)
    expect(b.avg[20]).toBeCloseTo((BARS[20].c + BARS[19].c + BARS[18].c + BARS[17].c + BARS[16].c) / 5, 9)
  })
})

describe('U5 a copy that cannot be computed', () => {
  it('refuses the run, naming the indicator, and never hands a column of blanks', () => {
    const broken = { ...PIN, tree: { type: 'call', name: 'no_such_function', args: [{ type: 'series', name: 'close' }] } }
    const supplied = scriptSupplyFor(defOf(PROGRAM, [broken]), BARS, {}, CTX, shipped.computeFor)
    expect(supplied.data).toBeUndefined()
    expect(supplied.refused.message).toMatch(/^This indicator uses Slow average: /)
  })

  it('one still gathering holds the run; a column of the wrong length refuses it', () => {
    const def = defOf(PROGRAM)
    expect(scriptSupplyFor(def, BARS, {}, CTX, () => ({}))).toEqual({ pending: true })
    expect(scriptSupplyFor(def, BARS, {}, CTX, () => ({ v: [1, 2, 3] })).refused.message).toMatch(/uses Slow average, which could not be computed/)
  })
})

describe('U6 the lookup', () => {
  const answer = (body, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body }))

  it('posts the declared list and hands on the server\'s copies', async () => {
    const f = answer({ uses: [PIN], refused: [] })
    vi.stubGlobal('fetch', f)
    expect(await resolveUses([{ alias: 'avg', name: 'Slow average', output: null }])).toEqual({ ok: true, uses: [PIN] })
    expect(f.mock.calls[0][0]).toBe(USES_ROUTE)
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ uses: [{ alias: 'avg', name: 'Slow average' }] })
    expect(f.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'include' })
  })

  it('a refused name is answered in the server\'s own sentence', async () => {
    vi.stubGlobal('fetch', answer({ uses: [], refused: [{ alias: 'avg', name: 'Nope', sentence: "you have no saved indicator named 'Nope'" }] }))
    expect(await resolveUses([{ alias: 'avg', name: 'Nope' }])).toEqual({ ok: false, error: "you have no saved indicator named 'Nope'" })
  })

  it('an answer is held for a program checked again; a lookup that could not be made is asked again', async () => {
    const good = answer({ uses: [PIN], refused: [] })
    vi.stubGlobal('fetch', good)
    await resolveUses([{ alias: 'avg', name: 'Slow average' }])
    await resolveUses([{ alias: 'avg', name: 'Slow average' }])
    expect(good).toHaveBeenCalledTimes(1)
    forgetResolvedUses()
    const down = vi.fn(async () => { throw new Error('offline') })
    vi.stubGlobal('fetch', down)
    expect(await resolveUses([{ alias: 'avg', name: 'Slow average' }])).toEqual({ ok: false, error: USES_UNREACHABLE })
    expect(await resolveUses([{ alias: 'avg', name: 'Slow average' }])).toEqual({ ok: false, error: USES_UNREACHABLE })
    expect(down).toHaveBeenCalledTimes(2)
    for (const body of [null, { uses: 'x' }, { uses: [], refused: [] }]) {              // an answer it cannot read, or short
      forgetResolvedUses()
      vi.stubGlobal('fetch', answer(body, body !== null))
      expect(await resolveUses([{ alias: 'avg', name: 'Slow average' }])).toEqual({ ok: false, error: USES_UNREACHABLE })
    }
  })

  it('nothing declared asks nothing', async () => {
    const f = answer({ uses: [], refused: [] })
    vi.stubGlobal('fetch', f)
    expect(await resolveUses([])).toEqual({ ok: true, uses: [] })
    expect(askedOf(undefined)).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })
})

describe('U7 the check', () => {
  it('resolves the names and its answer carries the copies to the stored document', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ uses: [PIN], refused: [] }) })))
    const check = await checkJs(PROGRAM, { bars: BARS, symbol: 'AAPL' })
    expect(check.ok).toBe(true)
    expect(check.meta.usesResolved).toEqual([PIN])
    expect(definitionFromScript({ source: PROGRAM }, check.meta, { id: 'u_checked00001' }).compute.uses).toEqual([PIN])
  })

  it('a name that cannot be used is the program\'s error, in the server\'s sentence', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ uses: [], refused: [{ alias: 'avg', name: 'Slow average', sentence: 'Slow average is a script indicator; only a formula\'s output can be used inside another indicator' }] }) })))
    expect(await checkJs(PROGRAM, { bars: BARS, symbol: 'AAPL' })).toEqual({ ok: false,
      error: `${USES_GUARD}: Slow average is a script indicator; only a formula's output can be used inside another indicator` })
  })

  it('CONTROL: a program that uses none is checked without a lookup', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    const check = await checkJs(wrap(''), { bars: BARS, symbol: 'AAPL' })
    expect(check.ok).toBe(true)
    expect('usesResolved' in check.meta).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('U8 a saved PROGRAM is used the same way', () => {
  const BASE = `indicator({
  name: 'Scaled close', inputs: { k: { type: 'int', default: 3 } },
  outputs: { scaled: { type: 'line' }, half: { type: 'histogram' } },
  compute(bar) { return { scaled: bar.close * bar.input.k, half: bar.close / 2 } },
})`
  const COPY = { alias: 'base', def_id: 'u_0123456789b0', version: 2, output: 'scaled', name: 'Scaled close', tree_hash: 'js1:copy', source: BASE, settings: { k: 3 } }
  const OVER = `indicator({
  name: 'Over', pane: 'own', uses: { base: 'Scaled close' },
  outputs: { gap: { type: 'line' }, got: { type: 'line' } },
  compute(bar) { const a = bar.use('base'); return { gap: a === null ? null : a - bar.close, got: a } },
})`

  it('its copy is held by its text and settings, and the schema holds that shape', () => {
    expect(isProgramCopy(COPY)).toBe(true)
    expect(isProgramCopy(PIN)).toBe(false)
    expect(isProgramCopy({ ...COPY, tree: SMA3 })).toBe(false)             // one or the other, never both
    expect(columnOfUse(COPY)).toBe('scaled')
    expect(columnOfUse(PIN)).toBe('v')
    expect(settingsOfUse(COPY)).toEqual({ k: 3 })
    expect(settingsOfUse(PIN)).toEqual({})
    const def = defOf(OVER, [COPY])
    expect(def.compute.uses).toEqual([COPY])
    expect(scriptUsesOf(def)).toEqual([COPY])
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(usesShapeError([COPY])).toBe(null)
    expect(usesShapeError([{ ...COPY, source: '  ' }])).toMatch(/base carries no program text a copy can hold/)
    expect(usesShapeError([{ ...COPY, source: 'x'.repeat(MAX_COPY_SOURCE + 1) }])).toMatch(/no program text a copy can hold/)
    expect(usesShapeError([{ ...COPY, tree: SMA3 }])).toMatch(/no program text a copy can hold/)
    expect(usesShapeError([{ ...COPY, tree_hash: '' }])).toMatch(/no program text a copy can hold/)
    expect(usesShapeError([{ ...COPY, settings: [3] }])).toMatch(/base carries no settings a copy can hold/)
    expect(usesShapeError([{ ...COPY, settings: undefined }])).toMatch(/no settings a copy can hold/)
    expect('uses' in defOf(OVER, [{ ...COPY, settings: null }]).compute).toBe(false)   // never stored half formed
  })

  it('its copy is one more JavaScript document: the text, one plot under the output read', () => {
    const d = definitionOfUse({ id: 'u_x' }, COPY)
    expect(d.compute).toMatchObject({ kind: 'script', source: BASE, data: [] })
    expect(d.plots).toEqual([{ key: 'scaled', label: 'Scaled close', style: 'line', role: 'primary' }])
    expect(d.id).toBe('__script-use:u_x:base:scaled')
    expect(definitionOfUse({ id: 'u_x' }, { ...COPY, tree_hash: 'js1:other' }).compute.fn).not.toBe(d.compute.fn)
    expect(definitionOfUse({ id: 'u_x' }, { ...COPY, output: 'half' }).plots[0].key).toBe('half')
  })

  it('the chart runs the copy and the program reads its output, at the settings the copy holds', () => {
    const cols = shipped.computeFor(defOf(OVER, [COPY]), BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    for (const i of [0, 7, 39]) {
      expect(cols.got[i]).toBeCloseTo(BARS[i].c * 3, 9)
      expect(cols.gap[i]).toBeCloseTo(BARS[i].c * 2, 9)
    }
    // the SETTING in the copy is the one its run is handed, and the OUTPUT in it is the one read
    const five = shipped.computeFor(defOf(OVER, [{ ...COPY, tree_hash: 'js1:five', settings: { k: 5 } }]), BARS, {}, CTX)
    expect(five.got[7]).toBeCloseTo(BARS[7].c * 5, 9)
    const half = shipped.computeFor(defOf(OVER, [{ ...COPY, tree_hash: 'js1:half', output: 'half' }]), BARS, {}, CTX)
    expect(half.got[7]).toBeCloseTo(BARS[7].c / 2, 9)      // (the same text and settings: a different run, by its output)
  })

  it('the copy is run on the chart pane it is drawn for, at its own settings', () => {
    const seen = []
    const computeFor = (d, b, i, c) => { seen.push({ id: d.id, kind: d.compute.kind, inputs: i, hostPane: c.hostPane }); return shipped.computeFor(d, b, i, c) }
    const supplied = scriptSupplyFor(defOf(OVER, [COPY, { ...PIN }]), BARS, {}, { ...CTX, hostPane: 'pane-7' }, computeFor)
    expect(seen).toEqual([
      { id: '__script-use:u_usesprogram01:base:scaled', kind: 'script', inputs: { k: 3 }, hostPane: 'pane-7' },
      { id: '__script-use:u_usesprogram01:avg', kind: 'ast', inputs: {}, hostPane: undefined }])     // CONTROL: a formula's copy, as before
    expect(Object.keys(supplied.data).sort()).toEqual([keyOfUse('avg'), keyOfUse('base')])
    expect(supplied.data[keyOfUse('base')][10]).toBeCloseTo(BARS[10].c * 3, 9)
  })

  it('a copy that stops, or no longer returns the output, refuses the run by the indicator\'s name', () => {
    const broken = { ...COPY, tree_hash: 'js1:broken', source: 'indicator({ outputs: { scaled: {} }, compute(bar) { return { scaled: nope } } })', settings: {} }
    const a = scriptSupplyFor(defOf(OVER, [broken]), BARS, {}, CTX, shipped.computeFor)
    expect(a.data).toBeUndefined()
    expect(a.refused.message).toMatch(/^This indicator uses Scaled close: .*nope/)
    const gone = scriptSupplyFor(defOf(OVER, [{ ...COPY, tree_hash: 'js1:gone', output: 'left' }]), BARS, {}, CTX, shipped.computeFor)
    expect(gone.refused.message).toMatch(/^This indicator uses Scaled close: the script does not return an output named `left`/)
    expect(gone.refused.guard).toBe('script:output-missing')
  })

  it('a copy still running holds the run, also while its last picture stands in; its landing draws the program', async () => {
    const def = defOf(OVER, [COPY])
    expect(scriptSupplyFor(def, BARS, {}, CTX, () => ({}))).toEqual({ pending: true })
    const stale = Object.defineProperty({ scaled: Float64Array.from(BARS, () => 7) }, HOST_PENDING_KEY, { value: { stale: true }, enumerable: false })
    expect(scriptSupplyFor(def, BARS, {}, CTX, () => stale)).toEqual({ pending: true })
    // CONTROL: the same column not marked stale is handed on
    expect(scriptSupplyFor(def, BARS, {}, CTX, () => ({ scaled: Float64Array.from(BARS, () => 7) })).data[keyOfUse('base')][3]).toBe(7)
    // and on a page whose sandbox is still loading: nothing, then the copy, then the program
    forgetScriptSandboxForTests()
    resetScriptColumns()
    expect(Object.keys(shipped.computeFor(def, BARS, {}, CTX))).toEqual([])
    await warmScriptLane()
    await new Promise((r) => setTimeout(r, 0))
    const cols = shipped.computeFor(def, BARS, {}, CTX)
    expect(cols.got[7]).toBeCloseTo(BARS[7].c * 3, 9)
  })
})

describe('U9 a used program may read other symbols, timeframes and UCT data', () => {
  const READER = `indicator({
  name: 'Versus SPY', symbols: ['SPY'],
  outputs: { ratio: { type: 'line' } },
  compute(bar) { const s = bar.symbol('SPY', 'close'); return { ratio: s === null ? null : bar.close / s } },
})`
  const COPY = { alias: 'rel', def_id: 'u_0123456789c0', version: 1, output: 'ratio', name: 'Versus SPY', tree_hash: 'js1:reader',
    source: READER, settings: {}, reads: { symbols: ['SPY'] } }
  const OVER = `indicator({
  name: 'Over', pane: 'own', uses: { rel: 'Versus SPY' },
  outputs: { got: { type: 'line' } },
  compute(bar) { return { got: bar.use('rel') } },
})`
  const SPY = BARS.map((b, i) => ({ t: b.t, o: 600 + i, h: 601 + i, l: 599 + i, c: 600.5 + i, v: 5000 }))
  const ctxWith = (secondary) => ({ ...CTX, historyFromListing: false, exchangeOf: () => null, secondary, hostPane: 'p1' })
  const HAVE = () => new Map([['SPY', { status: 'available', bars: SPY }]])

  it('the copy says what it reads, its document declares it, and the schema holds the shape', () => {
    expect(readsOfUse(COPY)).toEqual({ symbols: ['SPY'], timeframes: [], data: [] })
    expect(readsOfUse(PIN)).toEqual({ symbols: [], timeframes: [], data: [] })
    expect(readsOfUse({ ...COPY, reads: undefined })).toEqual({ symbols: [], timeframes: [], data: [] })
    const d = definitionOfUse({ id: 'u_x' }, { ...COPY, reads: { symbols: ['SPY', 'QQQ'], timeframes: ['W'], data: ['CBOE:VVIX'] } })
    expect(d.compute).toMatchObject({ kind: 'script', symbols: ['SPY', 'QQQ'], timeframes: ['W'], data: ['CBOE:VVIX'] })
    const bare = definitionOfUse({ id: 'u_x' }, { ...COPY, reads: undefined }).compute
    expect('symbols' in bare || 'timeframes' in bare).toBe(false)
    expect(bare.data).toEqual([])
    expect(usesShapeError([COPY])).toBe(null)
    for (const bad of [{}, ['SPY'], { symbols: [] }, { symbols: ['SPY'], other: ['x'] }, { symbols: ['SPY', 7] }, { symbols: [' '] },
      { symbols: Array.from({ length: MAX_COPY_READS + 1 }, () => 'S') }]) {
      expect(usesShapeError([{ ...COPY, reads: bad }]), JSON.stringify(bad).slice(0, 40)).toMatch(/rel carries no list of reads a copy can hold/)
    }
    expect(READ_KINDS).toEqual(['symbols', 'timeframes', 'data'])
  })

  it('⭐ the program that uses it LISTS what the copy reads in its own document, each name once', () => {
    const def = defOf(OVER, [COPY])
    expect(def.compute.symbols).toEqual(['SPY'])
    expect('timeframes' in def.compute).toBe(false)
    expect(def.compute.data).toEqual([])
    expect(validateDefinition(def).errors || []).toEqual([])
    // its own declaration first and as written, the copies' after it, a name both hold listed once
    const own = "indicator({ name: 'Own', symbols: ['QQQ', 'spy'], timeframes: ['M'], uses: { rel: 'Versus SPY' }, outputs: { x: {} }, compute(bar) { return { x: bar.use('rel') } } })"
    const many = { ...COPY, reads: { symbols: ['SPY', 'IWM'], timeframes: ['W', 'M'], data: ['CBOE:VVIX'] } }
    const merged = definitionFromScript({ source: own, data: ['SCR:RS_RATING_3M'] }, { ...metaOf(own), usesResolved: [many] }, { id: 'u_merged0000001' })
    expect(merged.compute.symbols).toEqual(['QQQ', 'SPY', 'IWM'])        // (the sandbox reads a declared symbol in capitals)
    expect(merged.compute.timeframes).toEqual(['M', 'W'])
    expect(merged.compute.data).toEqual(['SCR:RS_RATING_3M', 'CBOE:VVIX'])
    expect(withCopyReads(['a'], [many, PIN, null], 'symbols')).toEqual(['a', 'SPY', 'IWM'])
    expect(withCopyReads(undefined, undefined, 'data')).toEqual([])
    // CONTROL: a program that uses none keeps the lists it was given, the same array for its data
    const data = ['CBOE:VVIX']
    expect(definitionFromScript({ source: OVER, data }, metaOf(OVER), { id: 'u_plain00000001' }).compute.data).toBe(data)
  })

  it('so the chart fetches the copy\'s symbol for the program it draws', () => {
    expect(symTickersOf(defOf(OVER, [COPY]))).toEqual(['SPY'])
    expect(symTickersOf(defOf(OVER, [{ ...COPY, reads: undefined }]))).toEqual([])     // CONTROL
  })

  it('and the copy reads it from the chart\'s own store: the program reads the saved program\'s number', () => {
    const cols = shipped.computeFor(defOf(OVER, [COPY]), BARS, {}, ctxWith(HAVE()))
    expect(columnErrors(cols)).toEqual({})
    for (const i of [0, 11, 39]) expect(cols.got[i]).toBeCloseTo(BARS[i].c / SPY[i].c, 9)
  })

  it('while the symbol is still loading the run is held; a symbol the store refuses refuses it by the indicator\'s name', () => {
    const def = defOf(OVER, [COPY])
    expect(scriptSupplyFor(def, BARS, {}, ctxWith(new Map([['SPY', { status: 'loading' }]])), shipped.computeFor)).toEqual({ pending: true })
    const bad = { ...COPY, tree_hash: 'js1:bad', source: READER.replace(/SPY/g, 'NOT A TICKER'), reads: { symbols: ['NOT A TICKER'] } }
    const refused = scriptSupplyFor(defOf(OVER, [bad]), BARS, {}, ctxWith(HAVE()), shipped.computeFor)
    expect(refused.data).toBeUndefined()
    expect(refused.refused.message).toMatch(/NOT A TICKER/)
  })
})

describe('U10 a used program may itself use saved indicators', () => {
  // the middle program: its own number over the saved formula it uses
  const MID = `indicator({
  name: 'Above my average', uses: { avg: 'Slow average' },
  outputs: { gap: { type: 'line' } },
  compute(bar) { const a = bar.use('avg'); return { gap: a === null ? null : bar.close - a } },
})`
  const MIDCOPY = { alias: 'mid', def_id: 'u_0123456789c0', version: 3, output: 'gap', name: 'Above my average', tree_hash: 'js1:mid',
    source: MID, settings: {}, uses: [PIN] }
  const TOP = `indicator({
  name: 'Top', pane: 'own', uses: { mid: 'Above my average' },
  outputs: { got: { type: 'line' } },
  compute(bar) { return { got: bar.use('mid') } },
})`

  it('the copy holds the copies it was saved with, its document carries them as its own, and the schema holds the shape', () => {
    expect(usesOfUse(MIDCOPY)).toEqual([PIN])
    expect(usesOfUse(PIN)).toEqual([])
    expect(usesOfUse({ ...PIN, uses: [PIN] })).toEqual([])                 // a formula's copy holds none
    const d = definitionOfUse({ id: 'u_x' }, MIDCOPY)
    expect(d.compute.uses).toEqual([PIN])
    expect(scriptUsesOf(d)).toEqual([PIN])
    expect('uses' in definitionOfUse({ id: 'u_x' }, { ...MIDCOPY, uses: undefined }).compute).toBe(false)     // CONTROL
    // the copy inside is its own document, named under the copy that holds it
    expect(definitionOfUse(d, PIN).id).toBe('__script-use:__script-use:u_x:mid:gap:avg')
    const def = defOf(TOP, [MIDCOPY])
    expect(def.compute.uses).toEqual([MIDCOPY])
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(usesShapeError([MIDCOPY])).toBe(null)
    expect(usesShapeError([{ ...MIDCOPY, uses: [] }])).toMatch(/^mid > a list of at most 8 saved indicators/)
    expect(usesShapeError([{ ...MIDCOPY, uses: 'x' }])).toMatch(/^mid > a list of at most 8/)
    expect(usesShapeError([{ ...MIDCOPY, uses: [{ ...PIN, tree: undefined }] }])).toMatch(/^mid > avg carries no formula tree/)
    expect(usesShapeError([{ ...MIDCOPY, uses: [PIN, PIN] }])).toMatch(/^mid > each entry has its own name/)
    expect(usesShapeError([{ ...PIN, uses: [PIN] }])).toMatch(/avg carries a list of used indicators a formula's copy cannot hold/)
    const layer = (inner) => ({ ...MIDCOPY, alias: 'avg', uses: [inner] })
    expect(MAX_USE_DEPTH).toBe(3)
    expect(usesShapeError([layer(layer(PIN))])).toBe(null)                 // three layers
    expect(usesShapeError([layer(layer(layer(PIN)))])).toMatch(/saved indicators are used at most 3 layers deep/)
    expect('uses' in defOf(TOP, [layer(layer(layer(PIN)))]).compute).toBe(false)       // never stored half formed
  })

  it('⭐ the chart computes the layers from the inside out: the top reads the middle program\'s number', () => {
    const cols = shipped.computeFor(defOf(TOP, [MIDCOPY]), BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    expect(Number.isFinite(cols.got[0])).toBe(false)                       // no average yet: no value
    for (const i of [2, 11, 39]) expect(cols.got[i]).toBeCloseTo(BARS[i].c - sma3At(i), 9)
    // the copy INSIDE is what the middle one computes from: another tree there is another number here
    const SMA5 = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 5 }] }
    const five = shipped.computeFor(defOf(TOP, [{ ...MIDCOPY, tree_hash: 'js1:mid5', uses: [{ ...PIN, tree_hash: 'sha256:five', tree: SMA5 }] }]), BARS, {}, CTX)
    const sma5 = (BARS[11].c + BARS[10].c + BARS[9].c + BARS[8].c + BARS[7].c) / 5
    expect(five.got[11]).toBeCloseTo(BARS[11].c - sma5, 9)
  })

  it('three layers; and it is the copies inside that feed the middle one', () => {
    const OVER = `indicator({ name: 'Over top', uses: { t: 'Top' }, outputs: { x: {} },
  compute(bar) { const v = bar.use('t'); return { x: v === null ? null : v * 2 } } })`
    const TOPCOPY = { alias: 't', def_id: 'u_0123456789d0', version: 1, output: 'got', name: 'Top', tree_hash: 'js1:top', source: TOP, settings: {}, uses: [MIDCOPY] }
    const cols = shipped.computeFor(defOf(OVER, [TOPCOPY]), BARS, {}, CTX)
    expect(columnErrors(cols)).toEqual({})
    expect(cols.x[11]).toBeCloseTo((BARS[11].c - sma3At(11)) * 2, 9)
    // CONTROL: the middle copy handed WITHOUT its copies reads `avg` empty, so it has no number on any bar
    const bare = scriptSupplyFor(defOf(TOP, [{ ...MIDCOPY, tree_hash: 'js1:bare', uses: undefined }]), BARS, {}, CTX, shipped.computeFor)
    expect(bare.data[keyOfUse('mid')].every((v) => v === null)).toBe(true)
    const fed = scriptSupplyFor(defOf(TOP, [MIDCOPY]), BARS, {}, CTX, shipped.computeFor)
    expect(fed.data[keyOfUse('mid')][11]).toBeCloseTo(BARS[11].c - sma3At(11), 9)
  })

  it('a copy inside still running holds every layer above it', () => {
    const def = defOf(TOP, [MIDCOPY])
    const computeFor = (d, b, i, c) => (String(d.id).endsWith(':avg') ? {} : shipped.computeFor(d, b, i, c))
    // the middle copy's own run asks the registry for its inner copy; while the top is asked through a door that
    // answers "still running" for the middle one, the top is held
    expect(scriptSupplyFor(def, BARS, {}, CTX, (d, b, i, c) => (String(d.id).includes(':mid:') ? {} : computeFor(d, b, i, c)))).toEqual({ pending: true })
  })
})

describe('U11 a used program whose symbol is a setting is read at the choice it was saved with', () => {
  const benchText = (sym) => `indicator({
  name: 'Against a benchmark', inputs: { bench: { type: 'symbol', default: '${sym}' } },
  outputs: { ratio: { type: 'line' } },
  compute(bar) { const s = bar.symbol(bar.input.bench, 'close'); return { ratio: s === null ? null : bar.close / s } },
})`
  // as the server copies it: the saved setting is handed to its run, and its reads list the symbol that setting names
  const COPY = { alias: 'rel', def_id: 'u_0123456789e0', version: 2, output: 'ratio', name: 'Against a benchmark', tree_hash: 'js1:bench',
    source: benchText('SPY'), settings: { bench: 'SPY' }, reads: { symbols: ['SPY'] } }
  const OVER = `indicator({
  name: 'Over', pane: 'own', uses: { rel: 'Against a benchmark' },
  outputs: { got: { type: 'line' } },
  compute(bar) { return { got: bar.use('rel') } },
})`
  const SPY = BARS.map((b, i) => ({ t: b.t, o: 600 + i, h: 601 + i, l: 599 + i, c: 600.5 + i, v: 5000 }))
  const QQQ = BARS.map((b, i) => ({ t: b.t, o: 400 + i, h: 401 + i, l: 399 + i, c: 400.5 + i, v: 5000 }))
  const ctxWith = (secondary) => ({ ...CTX, historyFromListing: false, exchangeOf: () => null, secondary, hostPane: 'p1' })
  const store = () => new Map([['SPY', { status: 'available', bars: SPY }], ['QQQ', { status: 'available', bars: QQQ }]])

  it('⭐ the program lists the copy\'s symbol, the chart fetches it, and the copy reads it at the saved choice', () => {
    const def = defOf(OVER, [COPY])
    expect(def.compute.symbols).toEqual(['SPY'])
    expect(symTickersOf(def)).toEqual(['SPY'])
    const cols = shipped.computeFor(def, BARS, {}, ctxWith(store()))
    expect(columnErrors(cols)).toEqual({})
    for (const i of [0, 11, 39]) expect(cols.got[i]).toBeCloseTo(BARS[i].c / SPY[i].c, 9)
  })

  it('CONTROL: another saved choice is another read and another number', () => {
    const q = { ...COPY, tree_hash: 'js1:bench-q', source: benchText('QQQ'), settings: { bench: 'QQQ' }, reads: { symbols: ['QQQ'] } }
    const cols = shipped.computeFor(defOf(OVER, [q]), BARS, {}, ctxWith(store()))
    expect(cols.got[11]).toBeCloseTo(BARS[11].c / QQQ[11].c, 9)
    // a copy whose reads list ANOTHER symbol than its setting names is refused by the indicator's name, never read empty
    const wrong = scriptSupplyFor(defOf(OVER, [{ ...COPY, tree_hash: 'js1:bench-w', reads: { symbols: ['QQQ'] } }]), BARS, {}, ctxWith(store()), shipped.computeFor)
    expect(wrong.data).toBeUndefined()
    expect(wrong.refused.message).toMatch(/^This indicator uses Against a benchmark: the script declares SPY, which this indicator was not saved with/)
  })
})

describe('U12 the list of saved indicators the editor completes from', () => {
  afterEach(() => forgetResolvedUses())
  const LIST = [{ def_id: 'u_a', name: 'Slow average', version: 6, usable: true }]

  it('is asked once and held: every keystroke inside the quotes reads the same answer', async () => {
    const load = vi.fn(async () => ({ ok: true, indicators: LIST }))
    expect(await heldUsableIndicators({ now: 1000, load })).toBe(LIST)
    expect(await heldUsableIndicators({ now: 1500, load })).toBe(LIST)
    expect(await heldUsableIndicators({ now: 20999, load })).toBe(LIST)
    expect(load).toHaveBeenCalledTimes(1)
    await heldUsableIndicators({ now: 21000, load })                       // and asked again after a while
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('a list that could not be read is an empty one, and is asked for again the next time', async () => {
    const load = vi.fn(async () => ({ ok: false }))
    expect(await heldUsableIndicators({ now: 1000, load })).toEqual([])
    expect(await heldUsableIndicators({ now: 1001, load })).toEqual([])
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('a saved indicator that changed forgets it', async () => {
    const load = vi.fn(async () => ({ ok: true, indicators: LIST }))
    await heldUsableIndicators({ now: 1000, load })
    forgetResolvedUses()
    await heldUsableIndicators({ now: 1001, load })
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('U13 a used FORMULA may read other symbols on the chart\'s timeframe', () => {
  const VERSUS = { type: 'op', name: '/', args: [{ type: 'series', name: 'close' }, { type: 'sym', value: 'SPY', args: [{ type: 'series', name: 'close' }] }] }
  const REL = { alias: 'rel', def_id: 'u_0123456789d0', version: 2, output: 'value', name: 'Versus SPY', tree_hash: 'sha256:versus', tree: VERSUS,
    reads: { symbols: ['SPY'] } }
  const OVER = `indicator({
  name: 'Over', pane: 'own', uses: { rel: 'Versus SPY' },
  outputs: { got: { type: 'line' } },
  compute(bar) { const r = bar.use('rel'); return { got: r === null ? null : r * 100 } },
})`
  const SPY = BARS.map((b, i) => ({ t: b.t, o: 600 + i, h: 601 + i, l: 599 + i, c: 600.5 + i, v: 5000 }))
  const ctxWith = (secondary) => ({ ...CTX, historyFromListing: false, exchangeOf: () => null, secondary, hostPane: 'p1' })
  const HAVE = () => new Map([['SPY', { status: 'available', bars: SPY }]])

  it('the copy lists what it reads, and the schema holds that shape', () => {
    expect(readsOfUse(REL)).toEqual({ symbols: ['SPY'], timeframes: [], data: [] })
    const all = { symbols: ['SPY'], timeframes: ['W'], data: ['CBOE:VVIX'] }
    expect(readsOfUse({ ...REL, reads: all })).toEqual(all)
    expect(usesShapeError([{ ...REL, reads: all }])).toBe(null)
    expect(usesShapeError([REL])).toBe(null)
    expect(usesShapeError([PIN])).toBe(null)                                    // CONTROL: one that reads none carries none
    for (const bad of [{}, ['SPY'], { symbols: [] }, { symbols: ['SPY'], timeframes: [] }, { fields: ['CBOE:VVIX'] }, { symbols: ['SPY', 7] },
      { symbols: [' '] }, { symbols: Array.from({ length: MAX_COPY_READS + 1 }, () => 'S') }]) {
      expect(usesShapeError([{ ...REL, reads: bad }]), JSON.stringify(bad).slice(0, 40)).toMatch(/rel carries no list of reads a copy can hold/)
    }
    // its document is the formula document it always was: the tree, one plot
    const d = definitionOfUse({ id: 'u_x' }, REL)
    expect(d.compute).toMatchObject({ kind: 'ast', ast: VERSUS })
    expect('symbols' in d.compute).toBe(false)
  })

  it('⭐ the program that uses it LISTS the copy\'s symbols in its own document, so the chart fetches them', () => {
    const def = defOf(OVER, [REL])
    expect(def.compute.symbols).toEqual(['SPY'])
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(symTickersOf(def)).toEqual(['SPY'])
    // beside its own and another copy's, each once
    const own = "indicator({ name: 'Own', symbols: ['QQQ', 'spy'], uses: { rel: 'Versus SPY', avg: 'Slow average' }, outputs: { x: {} }, compute(bar) { return { x: bar.use('rel') } } })"
    const merged = definitionFromScript({ source: own }, { ...metaOf(own), usesResolved: [{ ...REL, reads: { symbols: ['SPY', 'IWM'] } }, PIN] }, { id: 'u_merged0000002' })
    expect(merged.compute.symbols).toEqual(['QQQ', 'SPY', 'IWM'])
    // CONTROL: a copy that reads none lists none
    expect('symbols' in defOf(OVER, [{ ...REL, reads: undefined, tree: SMA3 }]).compute).toBe(false)
    expect(symTickersOf(defOf(OVER, [{ ...REL, reads: undefined, tree: SMA3 }]))).toEqual([])
  })

  it('⭐ the formula lane finds the symbol in the chart\'s own store: the program reads the saved formula\'s number', () => {
    const cols = shipped.computeFor(defOf(OVER, [REL]), BARS, {}, ctxWith(HAVE()))
    expect(columnErrors(cols)).toEqual({})
    for (const i of [0, 11, 39]) expect(cols.got[i]).toBeCloseTo(100 * BARS[i].c / SPY[i].c, 9)
    // and it is the saved formula's own column on this chart, bar for bar
    const own = shipped.computeFor(definitionOfUse({ id: 'u_x' }, REL), BARS, {}, ctxWith(HAVE()))
    const got = scriptSupplyFor(defOf(OVER, [REL]), BARS, {}, ctxWith(HAVE()), shipped.computeFor)
    expect(got.data['use:rel']).toEqual(Array.from(own.v, (v) => (Number.isFinite(v) ? v : null)))
    expect(got.data['use:rel'][39]).toBeCloseTo(BARS[39].c / SPY[39].c, 9)
  })

  it('a bar the other symbol does not have is null for the program, never the bar before', () => {
    const gappy = new Map([['SPY', { status: 'available', bars: SPY.filter((_, i) => i !== 20) }]])
    const got = scriptSupplyFor(defOf(OVER, [REL]), BARS, {}, ctxWith(gappy), shipped.computeFor)
    expect(got.data['use:rel'][20]).toBe(null)
    expect(got.data['use:rel'][21]).toBeCloseTo(BARS[21].c / SPY[21].c, 9)
  })

  it('while the symbol is still loading the run is held; one the store holds no bars for refuses it by the indicator\'s name', () => {
    const def = defOf(OVER, [REL])
    expect(scriptSupplyFor(def, BARS, {}, ctxWith(new Map([['SPY', { status: 'loading' }]])), shipped.computeFor)).toEqual({ pending: true })
    expect(scriptSupplyFor(def, BARS, {}, ctxWith(new Map()), shipped.computeFor)).toEqual({ pending: true })
    const none = scriptSupplyFor(def, BARS, {}, ctxWith(new Map([['SPY', { status: 'unavailable', bars: [] }]])), shipped.computeFor)
    expect(none.data).toBeUndefined()
    expect(none.refused.message).toMatch(/^This indicator uses Versus SPY: /)
    expect(none.refused.message).toMatch(/SPY/)
  })
})

describe('U13b a used FORMULA may read UCT data and the last closed bar of a higher timeframe', () => {
  const C = { type: 'series', name: 'close' }
  const over = (other) => ({ type: 'op', name: '/', args: [C, other] })
  const copy = (tree, reads) => ({ alias: 'rel', def_id: 'u_0123456789d1', version: 1, output: 'value', name: 'Wide', tree_hash: `sha256:${JSON.stringify(reads)}`, tree, reads })
  const VOL = copy(over({ type: 'sym', value: 'CBOE:VVIX', args: [C] }), { data: ['CBOE:VVIX'] })
  const WEEK = copy(over({ type: 'tf', value: 'W', args: [C] }), { timeframes: ['W'] })
  const OVER = `indicator({
  name: 'Over', pane: 'own', uses: { rel: 'Wide' },
  outputs: { got: { type: 'line' } },
  compute(bar) { const r = bar.use('rel'); return { got: r === null ? null : r * 100 } },
})`
  const VVIX = BARS.map((b, i) => ({ t: b.t, o: 90 + i, h: 91 + i, l: 89 + i, c: 90.5 + i, v: 0 }))
  const ctxWith = (rows) => ({ ...CTX, historyFromListing: false, exchangeOf: () => null, hostPane: 'p1',
    secondary: new Map(rows ? [['CBOE:VVIX', { status: 'available', bars: rows }]] : []) })
  const own = (use, ctx) => Array.from(shipped.computeFor(definitionOfUse({ id: 'u_x' }, use), BARS, {}, ctx).v, (v) => (Number.isFinite(v) ? v : null))

  it('⭐ the program lists them, so the chart fetches the series and nothing else', () => {
    const vol = defOf(OVER, [VOL]); const week = defOf(OVER, [WEEK])
    expect(vol.compute.data).toEqual(['CBOE:VVIX'])
    expect(week.compute.timeframes).toEqual(['W'])
    for (const d of [vol, week]) expect(validateDefinition(d).errors || []).toEqual([])
    expect(symTickersOf(vol)).toEqual(['CBOE:VVIX'])
    expect(symTickersOf(week)).toEqual([])
  })

  it('⭐ a copy that reads UCT data hands the program the saved formula\'s own numbers', () => {
    const got = scriptSupplyFor(defOf(OVER, [VOL]), BARS, {}, ctxWith(VVIX), shipped.computeFor).data['use:rel']
    for (const i of [0, 11, 39]) expect(got[i]).toBeCloseTo(BARS[i].c / VVIX[i].c, 9)
    expect(got).toEqual(own(VOL, ctxWith(VVIX)))
    const cols = shipped.computeFor(defOf(OVER, [VOL]), BARS, {}, ctxWith(VVIX))
    expect(columnErrors(cols)).toEqual({})
    expect(cols.got[39]).toBeCloseTo(100 * BARS[39].c / VVIX[39].c, 9)
  })

  it('⭐ a copy that reads weeks hands it the last CLOSED week, as the saved formula reads it', () => {
    const got = scriptSupplyFor(defOf(OVER, [WEEK]), BARS, {}, ctxWith(), shipped.computeFor).data['use:rel']
    expect(got).toEqual(own(WEEK, ctxWith()))
    const ratio = got.map((v, i) => (v === null ? null : BARS[i].c / v))
    expect(got.filter((v) => v !== null).length).toBeGreaterThan(20)
    // every week it was divided by is a close some EARLIER bar had, never this bar's own week still forming
    ratio.forEach((w, i) => { if (w !== null) expect(BARS.slice(0, i).some((b) => Math.abs(b.c - w) < 1e-6), `bar ${i}`).toBe(true) })
  })

  it('⭐ a copy that reads a company figure is vouched for as the program\'s own read of it is, and reads the same number', () => {
    const REVENUE = { type: 'sym', value: 'EV-FRV-Q0', args: [C] }
    const figure = copy(REVENUE, { data: ['EV-FRV-Q0'] })
    const day = (i) => new Date(BARS[i].t * 1000).toISOString().slice(0, 10)
    const point = (publicAt, i, periodEnd, v) => ({ publicAt, knownFrom: day(i), periodEnd, v, method: 'direct', staleFrom: '2027-01-01' })
    const FIELD = { state: 'ok', knownFrom: day(0), points: [point(1, 0, '2023-09-30', 100), point(2, 20, '2023-12-31', 150)] }
    const ctx = { ...ctxWith(), secondary: new Map([[FINANCIAL_KEY, { status: 'available', symbol: 'AAPL', rev: '1',
      financial: { schema: 'uct.pine-financial/v1', symbol: 'AAPL', family: 'financial', familyState: 'ok', state: 'ready',
        refreshedAt: 1, fields: { 'TOTAL_REVENUE:FQ': FIELD } } }]]) }
    const itself = defOf(wrap(''), [])
    itself.compute.data = ['EV-FRV-Q0']
    const direct = scriptSupplyFor(itself, BARS, {}, ctx, shipped.computeFor).data['EV-FRV-Q0']
    expect([direct[10], direct[39]]).toEqual([100, 150])                    // CONTROL: the program's own read of it
    const got = scriptSupplyFor(defOf(OVER, [figure]), BARS, {}, ctx, shipped.computeFor)
    expect(got.refused).toBe(undefined)
    expect(got.data['use:rel']).toEqual(direct)
  })

  it('while the series is still loading the run is held', () => {
    expect(scriptSupplyFor(defOf(OVER, [VOL]), BARS, {}, ctxWith(), shipped.computeFor)).toEqual({ pending: true })
  })
})

describe('U14 a formula\'s copy is computed under the comparison rule its source is computed under', () => {
  const ABOVE = { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, SMA3] }
  const COPY = { ...PIN, tree: ABOVE, tree_hash: 'sha256:above' }
  const ASKS = `indicator({
  name: 'Asks', pane: 'own', uses: { avg: 'Slow average' },
  outputs: { got: { type: 'line' } },
  compute(bar) { const a = bar.use('avg'); return { got: a === null ? -1 : a } },
})`
  const column = (use) => scriptSupplyFor(defOf(ASKS, [use]), BARS, {}, CTX, shipped.computeFor).data['use:avg']

  it('its document says the rule the copy carries, and 2 when the copy carries none', () => {
    expect(definitionOfUse({ id: 'u_x' }, { ...COPY, semantics: 2 }).meta.semantics).toBe(2)
    expect(definitionOfUse({ id: 'u_x' }, COPY).meta.semantics).toBe(2)                    // a copy stored before the copy said
    expect('semantics' in definitionOfUse({ id: 'u_x' }, { ...COPY, semantics: 1 }).meta).toBe(false)
    expect(semanticsOfUse({ semantics: 1 })).toBe(1)
    expect(semanticsOfUse({ semantics: true })).toBe(2)
    expect(semanticsOfUse(null)).toBe(2)
  })

  it('⭐ a bar with no value compares as the source does: unknown under 2 (null for the program), false under 1 (0)', () => {
    // bars 0 and 1 have no three-bar average yet
    const two = column({ ...COPY, semantics: 2 })
    const one = column({ ...COPY, semantics: 1 })
    expect(two.slice(0, 2)).toEqual([null, null])
    expect(one.slice(0, 2)).toEqual([0, 0])
    expect(column(COPY)).toEqual(two)                                              // as the server always computed it
    expect(two.slice(2)).toEqual(one.slice(2))                                     // CONTROL: where there is a value they agree
    expect(new Set(two.slice(2)).size).toBe(2)
    // and the program reads exactly that
    const got = (use) => shipped.computeFor(defOf(ASKS, [use]), BARS, {}, CTX).got
    expect(Array.from(got({ ...COPY, semantics: 2 }).slice(0, 2))).toEqual([-1, -1])
    expect(Array.from(got({ ...COPY, semantics: 1 }).slice(0, 2))).toEqual([0, 0])
  })

  it('the schema takes rule 1 or 2 on a formula\'s copy, and none on a program\'s', () => {
    expect(usesShapeError([{ ...COPY, semantics: 1 }])).toBe(null)
    expect(usesShapeError([{ ...COPY, semantics: 2 }])).toBe(null)
    for (const bad of [3, true, '2', null, 0]) {
      expect(usesShapeError([{ ...COPY, semantics: bad }]), String(bad)).toMatch(/avg carries a comparison rule a copy cannot hold/)
    }
    const program = { alias: 'base', def_id: 'u_0123456789b0', version: 1, output: 'scaled', name: 'Scaled close', tree_hash: 'js1:x',
      source: "indicator({ outputs: { scaled: {} }, compute(bar) { return { scaled: bar.close } } })", settings: {} }
    expect(usesShapeError([program])).toBe(null)
    expect(usesShapeError([{ ...program, semantics: 2 }])).toMatch(/base carries a comparison rule a copy cannot hold/)
  })
})

describe('U15 the copy of a formula that came from a Pine script keeps what that means', () => {
  const BARINDEX = { type: 'series', name: 'barindex' }
  const FACTS = { recurrenceOrigin: 'pine', pineVersion: 5, doorVersion: 3 }
  const HERE = { ...PIN, tree: BARINDEX, tree_hash: 'sha256:barindex', semantics: 1 }
  const COPY = { ...HERE, pine: FACTS }
  const column = (use, ctx) => scriptSupplyFor(defOf(PROGRAM, [use]), BARS, {}, { ...CTX, ...ctx }, shipped.computeFor).data['use:avg']

  it('⭐ its count of bars is blank off the listing and right from it, as on the saved indicator', () => {
    expect(column(COPY, {})).toEqual(BARS.map(() => null))
    expect(column(COPY, { historyFromListing: true })).toEqual(BARS.map((_, i) => i))
    expect(column(HERE, {})).toEqual(BARS.map((_, i) => i))                 // CONTROL: written here, it is the loaded position
    const saved = { ...definitionOfUse({ id: 'u_x' }, HERE), id: 'u_0123456789ab', meta: { name: 'Slow average', ...FACTS } }
    const own = Array.from(shipped.computeFor(saved, BARS, {}, CTX).v, (v) => (Number.isFinite(v) ? v : null))
    expect(column(COPY, {})).toEqual(own)
    // CONTROL: a value that needs no such bar is not touched
    expect(column({ ...COPY, tree: SMA3, tree_hash: 'sha256:pine-sma' }, {})[9]).toBeCloseTo(sma3At(9), 9)
  })

  it('its document says so, and the schema takes only facts a copy can hold', () => {
    expect(definitionOfUse({ id: 'u_x' }, COPY).meta).toEqual({ name: 'Slow average', ...FACTS, storeSymbols: true })
    const def = defOf(PROGRAM, [COPY])
    expect(def.compute.uses[0].pine).toEqual(FACTS)
    expect(validateDefinition(def).errors || []).toEqual([])
    expect(usesShapeError([{ ...COPY, pine: { importedFrom: { dialect: 'pine' } } }])).toBe(null)
    expect(usesShapeError([{ ...COPY, pine: { ...FACTS, pineVersion: null, naConditionFalse: true } }])).toBe(null)
    for (const pine of [{}, [], null, { recurrenceOrigin: 'tc2000' }, { ...FACTS, liveIds: [] }, { ...FACTS, naConditionFalse: false },
      { ...FACTS, importedFrom: { dialect: 'pine' } }, { importedFrom: { dialect: 'pine', name: 'x' } }]) {
      expect(usesShapeError([{ ...COPY, pine }]), JSON.stringify(pine)).toMatch(/avg carries Pine facts a copy cannot hold/)
    }
    expect(usesShapeError([{ ...COPY, semantics: 2 }])).toMatch(/Pine facts/)
  })

  it('⭐ the other symbols and company figures it reads are still read as the program\'s own are', () => {
    const C = { type: 'series', name: 'close' }
    const VERSUS = { type: 'op', name: '/', args: [C, { type: 'sym', value: 'SPY', args: [C] }] }
    const ctx = { exchangeOf: () => null, secondary: new Map([['SPY', { status: 'available', bars: BARS.map((b) => ({ ...b, c: b.c + 300 })) }]]) }
    const reads = { ...COPY, tree: VERSUS, tree_hash: 'sha256:pine-spy', reads: { symbols: ['SPY'] } }
    const got = scriptSupplyFor(defOf(PROGRAM, [reads]), BARS, {}, { ...CTX, ...ctx }, shipped.computeFor)
    expect(got.refused).toBe(undefined)
    expect(got.data['use:avg'][20]).toBeCloseTo(BARS[20].c / (BARS[20].c + 300), 9)
    const figure = { ...COPY, tree: { type: 'sym', value: 'EV-FRV-Q0', args: [C] }, tree_hash: 'sha256:pine-rev', reads: { data: ['EV-FRV-Q0'] } }
    const d = definitionOfUse({ id: 'u_x' }, figure)
    expect([isPineOriginDoc(d), financialNeeded(d)]).toEqual([false, true])
    // a copy updated to keep the facts is another function, so the chart computes it again
    expect(definitionOfUse({ id: 'u_x' }, COPY).compute.fn).not.toBe(definitionOfUse({ id: 'u_x' }, HERE).compute.fn)
    expect(isPineOriginDoc({ meta: FACTS })).toBe(true)                     // CONTROL: the saved indicator itself
  })
})
