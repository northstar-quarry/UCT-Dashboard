// ⭐⭐ (2026-11-30, gap #2) THE JAVASCRIPT LANE DRAWS: colour by bar, fills, backgrounds, levels, candles, and labels /
// boxes / lines / tables with the script's own ids, through the chart's existing machinery. Rails:
//   * IDENTITY: a drawing updated by id is ONE drawing across bars and across runs (a new bar, a new run);
//   * NO LOOK-AHEAD: a drawing placed after the bar being computed is refused by name, even when the script catches it;
//   * CAPS: drawings alive at once, table cells, text length, each refused by name past its bound;
//   * COLOURS: a colour column holds the packed colour word `colours.js::objectHexToPacked` makes, and the shared fixture
//     (`tests/fixtures/js_drawings_parity.json`, also run by the server lane) is reproduced exactly here;
//   * HEIKIN ASHI: a candles output equals its formula, computed here independently, on the fixture's bars;
//   * the contract's two worked examples run, and the stored definition validates and draws through the binder's readers.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, ScriptLaneError, DRAWING_CAPS, preludeRefusalOf } from './jsLane/jsSandbox.js'
import { plotsFromScriptMeta, scriptObjectsPayload, SCRIPT_FORMING_NOTE_KEY, SCRIPT_DRAWING_GUARDS, scriptColumnKeysOf } from './jsLane/scriptDrawings.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf, drawsRunObjectsOn } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { objectHexToPacked } from './runtime/colours.js'
import BOUNDS from './jsLane/drawingBounds.json'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8'))
const CONTRACT = fs.readFileSync(path.join(ROOT, 'api/data/script_lane_contract.md'), 'utf8')
const BARS = FX.bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const run = (source, bars = BARS) => runScript(Q, source, { bars })
const refusedAs = (source, bars = BARS) => {
  try { run(source, bars) } catch (e) { expect(e).toBeInstanceOf(ScriptLaneError); return e }
  throw new Error('the script was not refused')
}
const vals = (c) => Array.from(c, (v) => (Number.isFinite(v) ? v : null))
const doc = (source, meta, id = 'u_jsdraw00001') => definitionFromScript({ source }, meta, { id })

describe('identity: one id is one drawing', () => {
  const LABEL = "indicator({ pane: 'price', outputs: { c: {} }, compute(bar) { bar.label('hi', bar.index, bar.high, 'H'); return { c: bar.close } } })"
  it('a label written on every bar is one drawing, on the last bar written', () => {
    const r = run(LABEL)
    expect(r.drawings).toHaveLength(1)
    expect(r.drawings[0]).toMatchObject({ id: 'hi', kind: 'label', born: 0, at: BARS.length - 1, props: { x: BARS.length - 1 } })
  })
  it('⭐ across runs (a new bar lands): still one drawing, the same id, moved to the new bar', () => {
    const d = doc(LABEL, run(LABEL).meta)
    const a = runtimeObjectsOf(computeFor(d, BARS.slice(0, -1), {}, { newestBarIsForming: false }))
    const b = runtimeObjectsOf(computeFor(d, BARS, {}, { newestBarIsForming: false }))
    expect(a.live.map((o) => o.id)).toEqual(['js:hi'])
    expect(b.live.map((o) => o.id)).toEqual(['js:hi'])
    expect(b.live[0].props.x).toBe(a.live[0].props.x + 1)
    expect(a.stats.nextId).not.toBe(b.stats.nextId)          // the binder's repaint signature moves with the drawing
  })
  it('bar.remove deletes; an id reused for another kind is refused by name', () => {
    const r = run("indicator({ outputs: { c: {} }, compute(bar) { bar.line('l', 0, 1, bar.index, 1); if (bar.isLast) bar.remove('l'); return { c: 1 } } })")
    expect(r.drawings).toEqual([])
    const e = refusedAs("indicator({ outputs: { c: {} }, compute(bar) { bar.line('x', 0, 1, bar.index, 1); bar.box('x', 0, 1, bar.index, 2); return { c: 1 } } })")
    expect(e.code).toBe(SCRIPT_DRAWING_GUARDS.object)
  })
})

// ⭐⭐ (2026-12-22, rig P5599 r2: a base boxed while flat and traced as a cup once it deepened stopped the whole script)
describe('an id drawn again as another kind', () => {
  const REKIND = (extra = '') => `indicator({ outputs: { c: {} }, compute(bar) {
    if (bar.index < 5) bar.box('z', 0, 2, bar.index, 1, { text: 'flat' })
    else bar.polyline('z', [[0, 1], [bar.index, 2]])
    ${extra}
    return { c: 1 } } })`
  it('on a LATER bar it is a redraw: the old drawing goes and the new one is born there', () => {
    const r = run(REKIND())
    expect(r.drawings).toHaveLength(1)
    expect(r.drawings[0]).toMatchObject({ id: 'z', kind: 'polyline', born: 5, at: BARS.length - 1 })
    expect(r.drawings[0].props.text).toBeUndefined()                   // nothing of the box is left on it
  })
  it('CONTROL: the same kind again keeps the drawing it was (born on its first bar)', () => {
    const r = run("indicator({ outputs: { c: {} }, compute(bar) { bar.box('z', 0, 2, bar.index, 1); return { c: 1 } } })")
    expect(r.drawings[0]).toMatchObject({ id: 'z', kind: 'box', born: 0, at: BARS.length - 1 })
  })
  it('⛔ CONTROL: two kinds under one id on the SAME bar are still refused by name, on a later bar too', () => {
    const e = refusedAs("indicator({ outputs: { c: {} }, compute(bar) { if (bar.index >= 3) { bar.label('z', bar.index, 1, 'a'); bar.line('z', 0, 1, bar.index, 1) } return { c: 1 } } })")
    expect(e.code).toBe(SCRIPT_DRAWING_GUARDS.object)
    expect(e.message).toContain("the id 'z' already names a label")
  })
  it('a line redrawn as another kind takes its fill with it, as bar.remove does; a table gives its cells back', () => {
    const fill = run(`indicator({ outputs: { c: {} }, compute(bar) {
      if (bar.index === 0) { bar.line('a', 0, 1, 1, 1); bar.line('b', 0, 2, 1, 2); bar.linefill('f', 'a', 'b') }
      if (bar.index === 2) bar.label('a', bar.index, 1, 'now a label')
      return { c: 1 } } })`)
    expect(fill.drawings.map((d) => `${d.kind}:${d.id}`).sort()).toEqual(['label:a', 'line:b'])
    const cells = run(`indicator({ outputs: { c: {} }, compute(bar) {
      if (bar.index === 0) bar.table('t', 'top_right', [['a', 'b'], ['c', 'd']])
      if (bar.index === 1) bar.label('t', bar.index, 1, 'x')
      if (bar.index === 2) bar.table('u', 'top_right', [['a']])
      return { c: 1 } } })`)
    expect(cells.drawings.map((d) => `${d.kind}:${d.id}`).sort()).toEqual(['label:t', 'table:u'])
  })
  it('⭐ across runs the chart holds one drawing under the id, of the newer kind', () => {
    const d = doc(REKIND(), run(REKIND()).meta)
    const a = runtimeObjectsOf(computeFor(d, BARS.slice(0, 4), {}, { newestBarIsForming: false }))
    const b = runtimeObjectsOf(computeFor(d, BARS, {}, { newestBarIsForming: false }))
    expect(a.live.map((o) => [o.id, o.family])).toEqual([['js:z', 'box']])
    expect(b.live.map((o) => [o.id, o.family])).toEqual([['js:z', 'polyline']])
  })
})

describe('no look-ahead', () => {
  // (2026-12-16) a drawing may be PLACED ahead, up to the bound (`drawingBounds.json` maxFutureBars): nothing is read there
  it('⭐ a drawing placed ahead of the bar is kept, the space right of the last bar included', () => {
    const r = run("indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.line('p', bar.index, 1, bar.index + 10, 2); bar.box('b', bar.index + 2, 3, bar.index + 40, 1); bar.label('t', bar.index + 5, 2, 'target') } return { c: 1 } } })")
    const by = Object.fromEntries(r.drawings.map((d) => [d.id, d.props]))
    expect(by.p).toMatchObject({ x1: BARS.length - 1, x2: BARS.length + 9 })
    expect(by.b).toMatchObject({ left: BARS.length + 1, right: BARS.length + 39 })
    expect(by.t.x).toBe(BARS.length + 4)
  })
  it('⛔ past the bound it is refused by name', () => {
    const e = refusedAs("indicator({ outputs: { c: {} }, compute(bar) { bar.line('p', bar.index, 1, bar.index + 501, 1); return { c: 1 } } })")
    expect(e.code).toBe('script:object-future')
    expect(e.message).toContain('after the bar being computed')
    expect(e.message).toContain('500 bars')
  })
  it('⛔ and stays refused when the script catches the error', () => {
    const e = refusedAs("indicator({ outputs: { c: {} }, compute(bar) { try { bar.box('b', 0, 1, bar.index + 600, 2) } catch (x) {} return { c: 1 } } })")
    expect(e.code).toBe('script:object-future')
  })
  it('a box may extend right on screen (no future bar is read)', () => {
    const r = run("indicator({ outputs: { c: {} }, compute(bar) { bar.box('b', 0, 2, bar.index, 1, { extend: 'right' }); return { c: 1 } } })")
    expect(r.drawings[0].props).toMatchObject({ right: BARS.length - 1, extend: 'right' })
  })
  it('⭐ a drawing last written on a bar still forming is marked, and said in the drawing note', () => {
    const p = scriptObjectsPayload([{ id: 'a', kind: 'label', born: 0, at: 9, props: { x: 9, y: 1 } },
      { id: 'b', kind: 'label', born: 0, at: 4, props: { x: 4, y: 1 } }], { barCount: 10, forming: true })
    expect(p.formingIds).toEqual(['a'])
    expect(p.notes[SCRIPT_FORMING_NOTE_KEY]).toContain('still forming')
    expect(scriptObjectsPayload([{ id: 'a', kind: 'label', born: 0, at: 9, props: {} }], { barCount: 10, forming: false }).notes).toBeUndefined()
  })
})

describe('caps, refused by name', () => {
  it('drawings alive at once', () => {
    const e = refusedAs(`indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) for (let i = 0; i <= ${BOUNDS.maxDrawings}; i++) bar.label('l' + i, bar.index, 1, ''); return { c: 1 } } })`)
    expect(e.code).toBe('script:object-cap')
    // at the cap exactly, it draws
    expect(run(`indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) for (let i = 0; i < ${BOUNDS.maxDrawings}; i++) bar.label('l' + i, bar.index, 1, ''); return { c: 1 } } })`).drawings).toHaveLength(BOUNDS.maxDrawings)
  })
  it('table cells and text length', () => {
    const rows = Math.ceil((BOUNDS.maxTableCells + 1) / 2)
    const e = refusedAs(`indicator({ outputs: { c: {} }, compute(bar) { const r = []; for (let i = 0; i < ${rows}; i++) r.push(['a', 'b']); bar.table('t', 'top_right', r); return { c: 1 } } })`)
    expect(e.code).toBe('script:table-cells-cap')
    const t = refusedAs(`indicator({ outputs: { c: {} }, compute(bar) { bar.label('x', bar.index, 1, 'y'.repeat(${BOUNDS.maxTextChars + 1})); return { c: 1 } } })`)
    expect(t.code).toBe('script:object')
    expect(DRAWING_CAPS).toEqual({ maxDrawings: BOUNDS.maxDrawings, maxTableCells: BOUNDS.maxTableCells, maxTextChars: BOUNDS.maxTextChars, maxFutureBars: BOUNDS.maxFutureBars })
  })
  it('a colour that is not hex, and an object returned without barColor, are refused by name', () => {
    expect(refusedAs("indicator({ outputs: { c: { type: 'background' } }, compute(bar) { return { c: 'reddish' } } })").code).toBe('script:colour')   // (2026-12-19) 'red' and rgba() are read now
    expect(refusedAs("indicator({ outputs: { c: {} }, compute(bar) { return { c: { value: 1, color: '#ffffff' } } } })").code).toBe('script:output')
    expect(preludeRefusalOf('Error: UCT-REFUSED[script:object-cap] too many')).toEqual({ guard: 'script:object-cap', message: 'too many' })
  })
})

describe('colours are numbers the chart paints and the server reads', () => {
  it('⭐⭐ every fixture case is reproduced exactly by the chart sandbox (the server lane reproduces the same file)', () => {
    for (const [name, c] of Object.entries(FX.cases)) {
      const r = run(c.source)
      expect(Object.keys(r.columns).sort(), name).toEqual(Object.keys(c.columns).sort())
      for (const [k, col] of Object.entries(c.columns)) expect(vals(r.columns[k]), `${name}.${k}`).toEqual(col)
      expect(r.drawings, name).toEqual(c.drawings)
      const { plots, paints } = plotsFromScriptMeta(r.meta, { above: { position: 'aboveBar', shape: 'arrowDown' }, below: { position: 'belowBar', shape: 'arrowUp' } })
      expect(plots, name).toEqual(c.plots)
      expect(paints, name).toEqual(c.paints)
    }
  })
  it('a packed colour is `objectHexToPacked`\'s word, opacity byte included', () => {
    const r = run("indicator({ outputs: { e: { type: 'line', color: '#2962ff', barColor: true }, b: { type: 'background', color: '#26a69a33' } }, compute(bar) { return { e: bar.isFirst ? { value: 1, color: '#f00' } : 2, b: true } } })")
    expect(r.columns.e__color[0]).toBe(objectHexToPacked('#FF0000'))
    expect(r.columns.e__color[1]).toBe(objectHexToPacked('#2962FF'))
    expect(r.columns.b[0]).toBe(objectHexToPacked('#26A69A33'))
  })
})

describe('Heikin Ashi', () => {
  it('⭐ the candles output equals the Heikin Ashi formula, computed here independently', () => {
    const r = run(FX.cases.heikinAshi.source)
    let po = null; let pc = null
    BARS.forEach((b, i) => {
      const c = (b.o + b.h + b.l + b.c) / 4
      const o = i === 0 ? (b.o + b.c) / 2 : (po + pc) / 2
      expect(r.columns.ha[i]).toBeCloseTo(c, 10)
      expect(r.columns.ha__open[i]).toBeCloseTo(o, 10)
      expect(r.columns.ha__high[i]).toBeCloseTo(Math.max(b.h, o, c), 10)
      expect(r.columns.ha__low[i]).toBeCloseTo(Math.min(b.l, o, c), 10)
      expect(r.columns.ha__color[i]).toBe(objectHexToPacked(c >= o ? '#26A69A' : '#EF5350'))
      po = o; pc = c
    })
  })
})

describe('the stored definition draws through the chart\'s own readers', () => {
  it('the contract\'s worked examples are the fixture\'s sources, verbatim', () => {
    const blocks = [...CONTRACT.matchAll(/```javascript\n([\s\S]*?)```/g)].map((m) => m[1])
    expect(blocks).toContain(FX.cases.trendEma.source)
    expect(blocks).toContain(FX.cases.openingRange.source)
  })
  it('⭐ each validates, computes every column through computeFor, and its drawings reach toRenderState', () => {
    for (const [name, c] of Object.entries(FX.cases)) {
      const d = doc(c.source, run(c.source).meta, `u_jsdraw${name.length}aaaa`.slice(0, 14))
      expect(validateDefinition(d).errors || [], name).toEqual([])
      const cols = computeFor(d, BARS, {}, { newestBarIsForming: false })
      expect(columnErrors(cols), name).toEqual({})
      expect(Object.keys(cols).sort(), name).toEqual(scriptColumnKeysOf(d).sort())
      expect(drawsRunObjectsOn(d, cols, null), name).toBe(c.drawings.length > 0)
      if (!c.drawings.length) continue
      const state = toRenderState(runtimeObjectsOf(cols).live, { bars: BARS })
      expect(state.counts.label + state.counts.box + state.counts.line + state.counts.table, name).toBe(c.drawings.length)
      expect(Object.values(state.dropped).reduce((a, b) => a + b, 0), name).toBe(0)
    }
  })
  it('the opening range draws one box and two lines per session, the box on its first half hour', () => {
    const r = run(FX.cases.openingRange.source)
    expect(r.drawings.map((x) => x.kind)).toEqual(['box', 'line', 'line', 'box', 'line', 'line'])
    const box = r.drawings[0]
    const inRange = BARS.slice(box.props.left, box.props.right + 1)
    expect(box.props.top).toBe(Math.max(...inRange.map((b) => b.h)))
    expect(box.props.bottom).toBe(Math.min(...inRange.map((b) => b.l)))
  })
})
