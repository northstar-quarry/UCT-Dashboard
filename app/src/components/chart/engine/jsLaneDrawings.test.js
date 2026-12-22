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
import { answerJob } from './jsLane/jsWorkerCore.js'
import { plotsFromScriptMeta, scriptObjectsPayload, droppedDrawingsSentence, SCRIPT_DROPPED_NOTE_KEY, SCRIPT_FORMING_NOTE_KEY, SCRIPT_DRAWING_GUARDS, scriptColumnKeysOf } from './jsLane/scriptDrawings.js'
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

// ⭐⭐ (2026-12-22, N496) the 501st drawing stopped the run and the chart drew nothing at all
describe('more drawings than the chart keeps: the newest of each kind stay', () => {
  const CAP = BOUNDS.maxDrawings
  const src = (body) => `indicator({ outputs: { c: {} }, compute(bar) { ${body}; return { c: 1 } } })`
  const onLast = (body) => src(`if (bar.isLast) { ${body} }`)
  const ids = (r, kind) => r.drawings.filter((d) => d.kind === kind).map((d) => d.id)
  const from = (p, a, n) => Array.from({ length: n }, (_, i) => p + (a + i))
  const long = Array.from({ length: 1400 }, (_, i) => ({ t: 946684800 + i * 86400, o: 10, h: 11, l: 9, c: 10, v: 1 }))
  const runLong = (s) => runScript(Q, s, { bars: long })

  it('501 labels and a box: the oldest label goes, the box is not theirs to take, no error', () => {
    const r = run(onLast(`bar.box('b', 0, 2, bar.index, 1); for (let i = 0; i <= ${CAP}; i++) bar.label('l' + i, bar.index, 1, 'x')`))
    expect(ids(r, 'label')).toEqual(from('l', 1, CAP))
    expect(ids(r, 'box')).toEqual(['b'])
    expect(r.dropped).toEqual({ label: 1 })
  })
  it('at the bound exactly nothing is dropped', () => {
    const r = run(onLast(`for (let i = 0; i < ${CAP}; i++) bar.label('l' + i, bar.index, 1, 'x')`))
    expect([r.drawings.length, r.dropped]).toEqual([CAP, {}])
  })
  it('THE CASE: a line a swing, redrawn to this bar until the next swing, never removed', () => {
    // a swing every second bar: 700 of them, the newest still reaching the last bar
    const r = runLong(src("if (bar.index % 2 === 0) bar.state.at = bar.index; bar.line('low' + bar.state.at, bar.state.at, 9, bar.index, 9, { color: '#26a69a' })"))
    const lines = r.drawings.filter((d) => d.kind === 'line')
    expect(lines.map((d) => d.id)).toEqual(Array.from({ length: CAP }, (_, i) => 'low' + 2 * (700 - CAP + i)))
    expect(r.dropped).toEqual({ line: 700 - CAP })
    expect(lines[CAP - 1].props.x2).toBe(1399)
    expect(lines[CAP - 1].at).toBe(1399)
  })
  it('an old line still being drawn when it is dropped comes back at its next update, as the newest, and is not said to be missing', () => {
    const r = runLong(src("bar.line('trend', 0, 9, bar.index, 10); if (bar.index < 900) bar.line('g' + bar.index, bar.index, 9, bar.index, 10)"))
    const lines = r.drawings.filter((d) => d.kind === 'line')
    expect(lines).toHaveLength(CAP)
    expect(lines.find((d) => d.id === 'trend').props.x2).toBe(1399)
    expect(r.dropped).toEqual({ line: 901 - CAP })                       // 'trend' came back each time: only the others are missing
  })
  it('one line too many, all redrawn on every bar: one is missing, however often they changed places', () => {
    const r = run(src(`for (let i = 0; i <= ${CAP}; i++) bar.line('g' + i, 0, 1, bar.index, 2)`))
    expect(ids(r, 'line')).toHaveLength(CAP)
    expect(ids(r, 'line')).toContain('g' + CAP)
    expect(r.dropped).toEqual({ line: 1 })
  })
  it('a dropped line takes its fills, and a fill on it afterwards is nothing drawn, not an error', () => {
    const r = run(onLast(`bar.line('a', 0, 1, 1, 1); bar.line('b', 0, 2, 1, 2); bar.linefill('f', 'a', 'b', { color: '#2962ff' });
      for (let i = 0; i < ${CAP - 1}; i++) bar.line('g' + i, 0, 1, 1, 1); bar.linefill('f', 'a', 'b', { color: '#2962ff' }); bar.linefill('f2', 'b', 'a', { color: '#2962ff' });
      bar.linefill('kept', 'b', 'g0', { color: '#2962ff' })`))
    expect(ids(r, 'linefill')).toEqual(['kept'])
    expect(r.dropped).toEqual({ line: 1, linefill: 1 })
  })
  it('⛔ CONTROL: a fill on a line never drawn, on one the script removed, or on a label is still refused', () => {
    const fill = `for (let i = 0; i <= ${CAP}; i++) bar.line('g' + i, 0, 1, 1, 1);`
    for (const bad of ["bar.linefill('f', 'nope', 'g5')", "bar.remove('g6'); bar.linefill('f', 'g6', 'g5')", "bar.remove('g0'); bar.linefill('f', 'g0', 'g5')", "bar.label('t', 0, 1, 'x'); bar.linefill('f', 't', 'g0')", "bar.linefill('f', 'g0', 'g0')"]) {
      expect(refusedAs(onLast(`${fill} ${bad}`)).code, bad).toBe('script:object')
    }
  })
  it('a fill moved to other lines goes with those, not with the lines it left', () => {
    const r = run(onLast("for (const k of ['a', 'b', 'c', 'd']) bar.line(k, 0, 1, 1, 1); bar.linefill('f', 'a', 'b', { color: '#2962ff' }); bar.linefill('f', 'c', 'd', { color: '#2962ff' }); bar.remove('a')"))
    expect(ids(r, 'linefill')).toEqual(['f'])
    expect(ids(run(onLast("for (const k of ['a', 'b', 'c', 'd']) bar.line(k, 0, 1, 1, 1); bar.linefill('f', 'a', 'b', { color: '#2962ff' }); bar.linefill('f', 'c', 'd', { color: '#2962ff' }); bar.remove('d')")), 'linefill')).toEqual([])
  })
  it('what the script removes itself is never said to be missing, dropped or not, nor the fill that went with it', () => {
    const r = runLong(src("bar.line('g' + bar.index, bar.index, 9, bar.index, 10); if (bar.index) bar.linefill('f' + bar.index, 'g' + (bar.index - 1), 'g' + bar.index, { color: '#2962ff' }); if (bar.index >= 600) bar.remove('g' + (bar.index - 600))"))
    expect(ids(r, 'line')).toEqual(from('g', 1400 - CAP, CAP))
    expect(r.dropped).toEqual({ line: 100, linefill: 100 })               // 600 wanted, 500 kept
  })
  it("a line shown ahead is a path of its own kind: it is drawn, and the script's oldest path makes room", () => {
    const s = run(`indicator({ inputs: { s: { type: 'int', default: 3 } }, outputs: { a: { type: 'line', color: '#26a69a', offset: 's' } }, compute(bar) { if (bar.isLast) for (let i = 0; i < ${CAP}; i++) bar.polyline('p' + i, [[0, 1], [1, 2]]); return { a: bar.close } } })`)
    expect(ids(s, 'polyline')).toEqual([...from('p', 1, CAP - 1), 'ahead:a'])
    expect(s.dropped).toEqual({ polyline: 1 })
  })
  it('a dropped table gives its cells back', () => {
    const r = run(onLast(`for (let i = 0; i < ${CAP + 50}; i++) { bar.table('t' + i, 'top_right', i < 60 ? [['a', 'b', 'c', 'd', 'e', 'f']] : []) } bar.table('last', 'top_right', [[${Array(BOUNDS.maxTableCells - 60).fill("'x'").join(',')}]])`))
    expect(r.dropped).toEqual({ table: 51 })                                // the 50 first took 300 cells with them: 60 stay, and 340 more fit
  })
  it('the member is told how many of each kind are missing', () => {
    expect(droppedDrawingsSentence({ line: 1243, label: 1 }, 500)).toBe("1 older label and 1,243 older lines are not drawn: the chart keeps this indicator's newest 500 of each kind")
    expect(droppedDrawingsSentence({ box: 1 }, 500)).toBe("1 older box is not drawn: the chart keeps this indicator's newest 500 of each kind")
    expect(droppedDrawingsSentence({}, 500)).toBeNull(); expect(droppedDrawingsSentence(undefined, 500)).toBeNull()
    const one = [{ id: 'a', kind: 'line', born: 0, at: 9, props: {} }]
    expect(Object.keys(scriptObjectsPayload(one, { barCount: 10, forming: true, dropped: { line: 3 }, kept: 500 }).notes)).toEqual([SCRIPT_DROPPED_NOTE_KEY, SCRIPT_FORMING_NOTE_KEY])
    expect(scriptObjectsPayload(one, { barCount: 10, forming: false, dropped: {}, kept: 500 }).notes).toBeUndefined()
  })
  it('the background worker answers the same count', () => {
    const src501 = onLast(`for (let i = 0; i <= ${CAP}; i++) bar.label('l' + i, bar.index, 1, 'x')`)
    const packed = new Float64Array(BARS.flatMap((b) => [b.o, b.h, b.l, b.c, b.v, b.t * 1000]))
    expect(answerJob(Q, { id: 1, source: src501, bars: packed, inputs: {}, data: {}, have: {} }).dropped).toEqual({ label: 1 })
  })
})

describe('caps, refused by name', () => {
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
