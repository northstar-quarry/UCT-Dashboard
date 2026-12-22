// app/src/components/chart/engine/ast/textRunFold.test.js
//
// ─── A TEXT BUILT IN ONE UNBROKEN RUN OF A FUNCTION BODY IS ONE TEXT ──────────
//
// `objectFnInline.js::foldTextRuns` (2026-12-21). A panel helper pads its label
// down the chart with line breaks: a text that starts as a literal, takes one
// piece per pass of a counted loop, then the caller's text. The local is
// reassigned, and a reassigned local is refused wherever it is read
// (`pine:state`), so every label of such a panel was dropped. With the call's
// arguments in place the passes are countable and the text is one expression.
//
// Every script here is written for this file. The expected texts are worked by
// hand from Pine's own rule for the loops served here: `for v = a to b` with
// `a <= b` and no `by` runs `b - a + 1` times.
import { describe, it, expect } from 'vitest'
import { translatePine } from './pine'
import { evaluateObjects } from '../objectRuntime'
import { foldTextRuns, TEXT_LOOP_MAX_PASSES } from './objectFnInline'

const LF = String.fromCharCode(10)
const src = (...lines) => ['//@version=5', 'indicator("t", overlay=true)', ...lines].join(LF)
const host = (s) => translatePine(s, { strict: true })
const diag = (t) => t.objectDiagnostics || {}

/** Run a host object program over `bars` synthetic bars (close 100 + bar, open 100.5: bar 0 is the only down bar). */
function run(t, bars = 6) {
  const trees = t.objects.trees
  const ev = (n, bar) => {
    if (!n) return NaN
    if (n.type === 'num') return n.value
    if (n.type === 'series') {
      if (n.name === 'barindex') return bar
      if (n.name === 'high') return 101 + bar
      if (n.name === 'close') return 100 + bar
      if (n.name === 'open') return 100.5
      return NaN
    }
    if (n.type === 'op') {
      const a = (n.args || []).map((x) => ev(x, bar))
      if (n.name === '>') return a[0] > a[1] ? 1 : 0
      if (n.name === '?:') return a[0] ? a[1] : a[2]
      return NaN
    }
    return NaN
  }
  const bind = (x) => (Array.isArray(x) ? x.map(bind)
    : x && typeof x === 'object'
      ? (x.v === 'tree' && Number.isInteger(x.tree) ? { v: 'graph', node: x.tree }
        : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, bind(v)])))
      : x)
  return evaluateObjects(bind(t.objects), { barCount: bars, readNode: (i, bar) => ev(trees[i], bar), readTime: (i) => i })
}
const labelTexts = (r) => r.live.filter((o) => o.family === 'label').map((l) => l.props.text)

/** The panel helper, with the lines that build its text given by the caller. */
const panel = (...build) => [
  'panel(_line, _text) =>',
  ...build.map((l) => '    ' + l),
  '    var label _la = na',
  '    label.delete(_la)',
  '    _la := label.new(bar_index, high, text = _acc)',
]
const IDIOM = ['_acc = ""', 'for _l = 0 to _line', '    _acc := _acc + "\\n"', '_acc := _acc + _text']

describe('a panel text padded by a counted loop is drawn', () => {
  it('⭐ `for _l = 0 to 2` is three line breaks, `0 to 0` is one, then the caller\'s text', () => {
    const t = host(src(...panel(...IDIOM), 'panel(2, "Top")', 'panel(0, "Base")'))
    expect(t.ok).toBe(true)
    expect(diag(t).droppedOps).toBe(0)
    expect(diag(t).textRunsFolded).toBe(2) // one per call site
    // each call keeps one label alive (it deletes the one before): two labels, one per row
    expect(labelTexts(run(t)).sort()).toEqual([LF + 'Base', LF + LF + LF + 'Top'].sort())
  })

  it('the caller\'s text may move with the bar: it is appended after the padding, whole', () => {
    const t = host(src(...panel(...IDIOM), 'panel(1, close > open ? "up" : "dn")'))
    expect(diag(t).droppedOps).toBe(0)
    // bar 0 closes 100 under its 100.5 open; every later bar closes above
    expect(labelTexts(run(t, 1))).toEqual([LF + LF + 'dn'])
    expect(labelTexts(run(t, 6))).toEqual([LF + LF + 'up'])
  })

  it('the `+=` spelling, from a first text that is not empty: `for i = 1 to 3` is three passes', () => {
    const t = host(src(...panel('_acc = ">"', 'for i = 1 to 3', '    _acc += "-"', '_acc += _text'), 'panel(0, "x")'))
    expect(diag(t).droppedOps).toBe(0)
    expect(labelTexts(run(t))).toEqual(['>---x'])
  })

  it('a loop that appends the caller\'s LITERAL text is that text once per pass', () => {
    const t = host(src(...panel('_acc = ""', 'for _l = 0 to _line', '    _acc := _acc + _text', '_acc := _acc + "."'), 'panel(2, "x")'))
    expect(diag(t).droppedOps).toBe(0)
    expect(labelTexts(run(t))).toEqual(['xxx.'])
  })

  it('appends with no loop fold too, in the order written', () => {
    const t = host(src(...panel('_acc = "a"', '_acc := _acc + "b"', '_acc := _acc + _text', '_acc += "!"'), 'panel(0, "c")'))
    expect(diag(t).droppedOps).toBe(0)
    expect(labelTexts(run(t))).toEqual(['abc!'])
  })

  it('the largest loop written out is the cap, and it is every pass', () => {
    const t = host(src(...panel('_acc = ""', `for i = 1 to ${TEXT_LOOP_MAX_PASSES}`, '    _acc := _acc + "."', '_acc := _acc + _text'), 'panel(0, "end")'))
    expect(diag(t).droppedOps).toBe(0)
    expect(labelTexts(run(t))).toEqual(['.'.repeat(TEXT_LOOP_MAX_PASSES) + 'end'])
  })
})

describe('what is not such a run stays refused, by name', () => {
  const refused = (t) => {
    expect(diag(t).dropReasons['create:label']).toBeGreaterThanOrEqual(1)
    expect(diag(t).textRunsFolded).toBeUndefined()
    expect(JSON.stringify(diag(t).textDrops || [])).toMatch(/pine:state/)
  }

  it('a loop whose end is only known while the bar runs counts no passes', () => {
    refused(host(src(...panel(...IDIOM), 'panel(bar_index % 3, "x")')))
  })

  it('a statement standing between the first text and the loop breaks the run', () => {
    refused(host(src(...panel('_acc = ""', 'gap = close', 'for _l = 0 to _line', '    _acc := _acc + "\\n"', '_acc := _acc + _text'),
      'panel(2, "x")')))
  })

  it('a write under a condition after the run is one this reader cannot fold', () => {
    refused(host(src(...panel(...IDIOM, 'if close > open', '    _acc := _acc + "!"'), 'panel(2, "x")')))
  })

  it('a first value that is not a text literal is not folded (`string(na)` plus a text has no capture)', () => {
    refused(host(src(...panel('_acc = string(na)', 'for _l = 0 to _line', '    _acc := _acc + "\\n"', '_acc := _acc + _text'),
      'panel(2, "x")')))
  })

  it('a loop that appends something other than a text literal is not counted out', () => {
    refused(host(src(...panel('_acc = ""', 'for _l = 0 to _line', '    _acc := _acc + _text', '_acc := _acc + "."'),
      'panel(2, close > open ? "a" : "b")')))
  })

  it('a loop that appends a literal AND something more is not counted out as the literal alone', () => {
    refused(host(src(...panel('_acc = ""', 'for _l = 0 to _line', '    _acc := _acc + "-" + str.tostring(close)', '_acc := _acc + _text'),
      'panel(2, "x")')))
  })

  it('a loop written downward is not counted: no capture witnesses how Pine steps it', () => {
    refused(host(src(...panel('_acc = ""', 'for i = 3 to 1', '    _acc := _acc + "-"', '_acc := _acc + _text'), 'panel(0, "x")')))
  })

  it('a loop with a step is not counted (`by`)', () => {
    refused(host(src(...panel('_acc = ""', 'for _l = 0 to 4 by 2', '    _acc := _acc + "\\n"', '_acc := _acc + _text'), 'panel(2, "x")')))
  })

  it('one pass over the cap is not written out', () => {
    refused(host(src(...panel('_acc = ""', `for i = 0 to ${TEXT_LOOP_MAX_PASSES}`, '    _acc := _acc + "."', '_acc := _acc + _text'),
      'panel(0, "x")')))
  })

  // ⚰️ Until 2026-12-21 only `:=` made a function's local a reassigned one, so this label read "1".
  it('a NUMBER changed only by `+=` is a reassigned local: refused, never read as its first value', () => {
    for (const step of ['n += 1', 'n := n + 1']) {
      const t = host(src('panel(_text) =>', '    n = 1', '    ' + step, '    _acc = _text + str.tostring(n)', '    var label _la = na',
        '    label.delete(_la)', '    _la := label.new(bar_index, high, text = _acc)', 'panel("x")'))
      expect(diag(t).dropReasons['create:label']).toBe(1)
      expect(JSON.stringify(diag(t).textDrops)).toMatch(/`n` changes as the function `panel` runs/)
    }
  })

  it('a text appended under a condition by `+=` is refused the same way', () => {
    refused(host(src(...panel('_acc = "a"', 'if close > open', '    _acc += "b"'), 'panel(0, "x")')))
  })

  it('a helper that never reassigns its text was read before and still is', () => {
    const t = host(src('panel(_text) =>', '    _acc = "> " + _text', '    var label _la = na', '    label.delete(_la)',
      '    _la := label.new(bar_index, high, text = _acc)', 'panel("x")'))
    expect(diag(t).droppedOps).toBe(0)
    expect(diag(t).textRunsFolded).toBeUndefined()
    expect(labelTexts(run(t))).toEqual(['> x'])
  })
})

describe('foldTextRuns, on the statements themselves', () => {
  const isPunct = (tk, v) => !!tk && tk.kind === 'punct' && tk.value === v
  const h = { isPunct }
  const id = (value) => ({ kind: 'ident', value })
  const p = (value) => ({ kind: 'punct', value })
  const s = (value) => ({ kind: 'string', value })
  const n = (value) => ({ kind: 'number', value, raw: String(value) })
  const st = (header, sub = []) => ({ header, sub })
  const body = () => [
    st([id('x'), p('='), s('')]),
    st([id('for'), id('i'), p('='), n(0), id('to'), n(2)], [st([id('x'), p(':='), id('x'), p('+'), s('ab')])]),
    st([id('x'), p(':='), id('x'), p('+'), id('t')]),
    st([id('use'), p('('), id('x'), p(')')]),
  ]

  it('rewrites the run as one declaration and takes the name out of the mutable set', () => {
    const meta = { mutable: new Set(['x']), carried: new Set() }
    const out = foldTextRuns(body(), meta, h)
    expect(out.folded).toBe(1)
    expect(meta.mutable.has('x')).toBe(false)
    expect(out.stmts.map((x) => x.header.map((tk) => (tk.kind === 'string' ? JSON.stringify(tk.value) : String(tk.value))).join(' ')))
      .toEqual(['x = "" + "ababab" + t', 'use ( x )'])
  })

  it('leaves a name that is not mutable, or that a loop carries, alone', () => {
    expect(foldTextRuns(body(), { mutable: new Set(['y']) }, h).folded).toBe(0)
    const carried = { mutable: new Set(['x']), carried: new Set(['x']) }
    const same = body()
    expect(foldTextRuns(same, carried, h).stmts).toBe(same)
    expect(carried.mutable.has('x')).toBe(true)
  })

  it('a fractional bound, a name, or an end below the start is not a count', () => {
    for (const bad of [{ kind: 'number', value: 1.5, raw: '1.5' }, { kind: 'number', value: 2, raw: '2.0' }, id('k'), n(-1)]) {
      const b = body()
      b[1].header[5] = bad
      const meta = { mutable: new Set(['x']) }
      expect(foldTextRuns(b, meta, h).folded).toBe(0)
      expect(meta.mutable.has('x')).toBe(true)
    }
  })
})
