// app/src/components/chart/engine/ast/textRefusalNames.test.js
//
// ─── ⭐⭐ W3-S1 (2026-11-02) — A CELL'S TEXT IS DRAWN BY A PUBLISHED RULE, OR REFUSED BY NAME ─
//
// The W3 census (`docs/pine/census/w3-object-why-2026-11-02.json`) counted 22 table cells
// dropped as `cell:text` whose `cellTextWhy` read "no refusal recorded": the text reader
// gave up without saying on what. Read at their source lines they are seven SHAPES
// (`docs/pine/capture-queue-2026-11-02-w3.md`), and this file pins what S1 did with each:
//
//   A  `str.format`'s number elements are carried (engine 135: `hist-check-39` and `-40` answered the capture rows);
//   B  every other shape is refused BY NAME: `cellTextWhy` carries the guard and the
//      spelled shape, never "no refusal recorded" — the `{N,date,…}` element, and the per-pass loop shapes (an
//      element picked out of a list by the counter, a helper over a per-pass value, a `?:` that moves per pass);
//   C  controls: what drew before draws unchanged.
//
// ⛔ The named refusal rides `lastTextRefusal`, NOT `lastCanonRefusal`: the latter is read
// to DECIDE (`rtAdmits`), and a `pine:block` written there would have opened the runtime
// lane to cells it never served. A rail below asserts the drop COUNT is unchanged by the
// naming.
import { describe, it, expect } from 'vitest'

import { translatePine } from './pine'
import { assertObjectProgram } from './objectProgram'
import { compileMessagePattern, formatMessageNumber, isMessageNumberFormat } from '../pineTextFormat.js'
import { buildObjectLane, runObjectLane } from '../runtime/objectLane.js'
import { OBJECT_STATUS } from '../objectRuntime'
import { toRenderState } from '../objectRenderState'
import { probeObjectRuntime } from '../runtime/runtimeColumns'

const LF = String.fromCharCode(10)
const HEAD = ['//@version=6', 'indicator("t", overlay = true)']
const TBL = 'var table t = table.new(position.top_right, 5, 5)'
const script = (...lines) => [...HEAD, ...lines].join(LF) + LF

/** The object program's cell ops and the text reader's diagnostics for one script. */
const cells = (src) => {
  const t = translatePine(src, {})
  const ops = (t.objects && t.objects.ops) || []
  const d = t.objectDiagnostics || {}
  return { t, cells: ops.filter((o) => o.k === 'cell'), why: d.cellTextWhy || [], dropped: d.dropReasons || {} }
}
const findNum = (node) => {
  if (!node || typeof node !== 'object') return null
  if (node.t === 'num') return node
  for (const v of Object.values(node)) {
    const hit = findNum(v)
    if (hit) return hit
  }
  return null
}

// ── the probe scripts: this branch's own text, one per shape ──────────────────
const P = {
  percent: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("{0,number,percent}", close / open - 1))'),
  percentSpaced: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("Expected return is {0, number, percent}", close / open - 1))'),
  date: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("{0,date,yyyy-MM-dd}", time))'),
  numberBare: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("{0,number}", close))'),
  integer: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("{0,number,integer}", close))'),
  // ⭐ CENSUS-WAVE2 — a block-local list read by the counter is now READ (`objectBlockArray.test.js`); the
  // `array.set` keeps this probe a list the reader still refuses, so the sentence stays pinned.
  loopList: script('if barstate.islast', `    ${TBL}`, '    string[] headers = array.from("A", "B", "C")', '    array.set(headers, 0, "Z")', '    for i = 0 to 2', '        table.cell(t, i, 0, array.get(headers, i))'),
  loopHelper: script('f_txt(float v) =>', '    v > 0 ? "up" : "down"', 'if barstate.islast', `    ${TBL}`, '    float[] vals = array.from(close - open, open - close)', '    for i = 0 to 1', '        table.cell(t, i, 1, f_txt(array.get(vals, i)))'),
  loopTernary: script('if barstate.islast', `    ${TBL}`, '    for k = 0 to 2', '        bool onMark = k == 1', '        table.cell(t, 0, k, (onMark ? "< " : "") + str.tostring(close + k * syminfo.mintick, format.mintick))'),
  loopLocal: script('if barstate.islast', `    ${TBL}`, '    float[] rs = array.from(close, open, high, low)', '    for i = 0 to 3', '        float x = array.get(rs, i)', '        string xTxt = na(x) ? "-" : str.tostring(x, "#.#")', '        table.cell(t, i + 1, 2, xTxt)'),
  control: script('if barstate.islast', `    ${TBL}`, '    table.cell(t, 0, 0, str.format("{0,number,#.##}", close))', '    table.cell(t, 1, 0, "C " + str.tostring(close, "#.##"))'),
  helperParam: script('f_cell(table _t, int _r, string _s) =>', '    table.cell(_t, 0, _r, _s)', 'if barstate.islast', `    ${TBL}`, '    f_cell(t, 0, "hello")', '    f_cell(t, 1, "A " + str.tostring(close, "#.##"))'),
}

describe('A — a number element is carried (`hist-check-39`, `-40`: Q-W3-2 and Q-W3-3 are answered)', () => {
  it('⭐ `percent`, spaced or not, `integer` and a bare `{N,number}`', () => {
    for (const [src, fmt] of [[P.percent, 'percent'], [P.percentSpaced, 'percent'], [P.integer, 'integer'], [P.numberBare, '#,##0.###']]) {
      const { cells: got, dropped } = cells(src)
      expect(dropped).toEqual({})
      expect(findNum(got[0].props.text.node)).toMatchObject({ t: 'num', form: 'message', fmt })
    }
  })
  it('⛔ the type keyword is trimmed as Java String.trim does: U+0000..U+0020 only, never NBSP', () => {
    expect(compileMessagePattern('{0,\u00a0number,percent}', 1).ok).toBe(false)
    expect(compileMessagePattern('{0, number ,percent}', 1).ok).toBe(true)
  })
  it('⛔ the document validator still refuses a pattern this module does not read', () => {
    expect(isMessageNumberFormat('percent')).toBe(true)
    for (const f of ["'x'#", '#,', '0.0E0', '0#']) expect(isMessageNumberFormat(f), f).toBe(false)
  })
})

describe('B — every other S1 shape is refused BY NAME, never "no refusal recorded"', () => {
  const whyOf = (src) => {
    const got = cells(src)
    expect(got.dropped['cell:text'], 'the cell is still dropped').toBeGreaterThan(0)
    expect(got.why.length, 'a reason is recorded').toBeGreaterThan(0)
    for (const w of got.why) expect(w).not.toContain('no refusal recorded')
    return got
  }

  it('⛔ `{N,date,…}` — the text reader\'s own refusal, naming the element', () => {
    const { why } = whyOf(P.date)
    expect(why[0]).toMatch(/pine:text-value/)
    expect(why[0]).toMatch(/`str\.format` has a `\{N,date,…\}` element/)
  })

  it('⛔ a string list read by the counter: `loop:per-pass`, the shape spelled', () => {
    const { why } = whyOf(P.loopList)
    expect(why[0]).toMatch(/^cell@\d+: loop:per-pass the `text` slot moves per pass of the loop and is /)
    expect(why[0]).toMatch(/an element picked out of a list by the counter: `array\.get\(headers, i\)`/)
  })

  it('⛔ a helper called over a per-pass value, spelled with its argument', () => {
    const { why } = whyOf(P.loopHelper)
    expect(why[0]).toMatch(/loop:per-pass/)
    expect(why[0]).toMatch(/a helper called over a per-pass value: `f_txt\(array\.get\(vals, i\)\)`/)
  })

  it('⛔ a `?:` whose test moves per pass, reached through a `+` and through a local', () => {
    const viaPlus = whyOf(P.loopTernary)
    expect(viaPlus.why[0]).toMatch(/loop:per-pass/)
    expect(viaPlus.why[0]).toMatch(/a `\?:` whose test or arm moves per pass: `onMark \? "< " : ""`/)
    const viaLocal = whyOf(P.loopLocal)
    expect(viaLocal.why[0]).toMatch(/a `\?:` whose test or arm moves per pass: `na\(x\) \? "-" : str\.tostring\(x, "#\.#"\)`/)
  })

  it('⛔ the naming changes NO decision: the drop counts are what they were', () => {
    // one dropped cell OP per probe (a loop's cell is one op, however many passes), and
    // the loop probes' `loop:empty` beside it — measured on the merge base before the
    // names landed (W3-S1 probes, 2026-11-02)
    for (const src of [P.date]) expect(cells(src).dropped).toEqual({ 'cell:text': 1 })
    for (const src of [P.loopList, P.loopHelper, P.loopTernary, P.loopLocal]) {
      expect(cells(src).dropped).toEqual({ 'cell:text': 1, 'loop:empty': 1 })
    }
  })

  it("⛔ a create's content slot names the text reader's refusal too (`createDropWhy`)", () => {
    const t = translatePine(script('if barstate.islast', '    label.new(bar_index, close, str.format("{0,date,yyyy-MM-dd}", time))'), {})
    const why = (t.objectDiagnostics || {}).createDropWhy || []
    expect(why.length, 'the label create is dropped and named').toBeGreaterThan(0)
    for (const w of why) expect(w).not.toContain('no refusal recorded')
    expect(why.join(' | ')).toMatch(/text: pine:text-value `str\.format` has a `\{N,date,…\}` element/)
  })
})

describe('C — controls: what drew before draws unchanged', () => {
  it('`{N,number,#.##}` and `str.tostring(x, "#.##")` cells are carried, nothing refused', () => {
    const { cells: got, dropped, why } = cells(P.control)
    expect(dropped['cell:text']).toBeUndefined()
    expect(why).toEqual([])
    expect(got).toHaveLength(2)
    expect(findNum(got[0].props.text.node)).toMatchObject({ t: 'num', form: 'message', fmt: '#.##' })
    expect(findNum(got[1].props.text.node)).toMatchObject({ t: 'num', fmt: '#.##' })
  })
  it('a helper that performs `table.cell` with a string parameter carries both cells (the S1-G shape of the census reads; its silent cell was a `{N,time,…}` element in the argument)', () => {
    const { cells: got, dropped, why } = cells(P.helperParam)
    expect(dropped['cell:text']).toBeUndefined()
    expect(why).toEqual([])
    expect(got).toHaveLength(2)
    expect(got[0].props.text.node).toEqual({ t: 'lit', s: 'hello' })
    expect(got[1].props.text.node).toMatchObject({ t: 'cat', args: [{ t: 'lit', s: 'A ' }, { t: 'num', fmt: '#.##' }] })
  })
  it('the bare `{N}` rendering is what the liquidation-levels capture pinned', () => {
    expect(formatMessageNumber(120.42566666666667)).toBe('120.426')
    expect(formatMessageNumber(5)).toBe('5')
    expect(formatMessageNumber(1000)).toBe('1,000')
  })
})

describe("D — the text reader's refusal never takes the place of an admitting one (C18 door)", () => {
  // A text bound below a stepped-over loop (`bias`) writes the admitting `pine:block` refusal; the
  // label's text then BUILDS (with a runtime placeholder for `bias`) but nests past
  // TEXT_NODE_MAX_NEST, so `fitTextNest` refuses it BY NAME (`pine:text-value`) and `valueRef` asks
  // the runtime lane for the WHOLE text. That ask reads `lastCanonRefusal`: a text refusal written
  // there would close the lane and drop a label the door carries (muts2.json M19).
  const chain = (n, tail) => {
    let e = tail
    for (let k = n; k >= 1; k--) e = `close > open + ${k} ? "L${k}" : (${e})`
    return e
  }
  const LOOPNET = ['if barstate.islast', '    int i = 0', '    float net = 0.0', '    while i < 3', '        net -= close[i]', '        i += 1',
    '    bias = net > 0 ? "LONG" : "SHORT"']
  const door = (src) => translatePine(src, { strict: true, objects: true, objectRuntimeCheck: probeObjectRuntime })

  it('⛔ a too-deep text after an admitting refusal is still read whole from the runtime lane', () => {
    const t = door(script(...LOOPNET, `    label.new(bar_index, close, ${chain(18, 'bias')})`, 'plot(close)'))
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons || {}).toEqual({})
    expect(((t.objects && t.objects.ops) || []).filter((o) => o.k === 'create' && o.family === 'label')).toHaveLength(1)
    const at = (t.objects && t.objects.runtime && t.objects.runtime.at) || []
    expect(at.filter((a) => a.kind === 'text').map((a) => a.node && a.node.type)).toContain('ternary')
  })

  it('⛔ CONTROL — with no admitting refusal the same depth is dropped, named `pine:text-value`', () => {
    const t = door(script('if barstate.islast', `    label.new(bar_index, close, ${chain(18, '"x"')})`, 'plot(close)'))
    const d = t.objectDiagnostics || {}
    expect(d.dropReasons).toEqual({ 'create:label': 1 })
    expect((d.createDropWhy || []).join(' | ')).toMatch(/text: pine:text-value this text's node nests deeper than the runtime reads/)
  })
})

