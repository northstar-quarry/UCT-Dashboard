// app/src/components/chart/builder/memberPane/runtimeOutputArguments.test.js
//
// ─── EVERY ARGUMENT OF EVERY OUTPUT CALL, ON THE PER-BAR LANE: CARRIED, NAMED, WITHHELD OR HARMLESS ─────────────
//
// (2026-12-21) A document drawn bar by bar takes each row's presentation from the host translation's output
// record. An argument in no record was drawn as if it were not written, with no word: `plot(1, show_last = 1)` was
// a line across the whole chart where TradingView draws one bar.
//
// THE RAIL. `TABLE` lists every named argument of `plot`, `plotshape`, `plotchar`, `hline`, `bgcolor` and
// `barcolor` (Pine v5 / v6 reference signatures) with what this lane does about it, and each case is ASKED of the
// door and held to its class:
//
//   carried    the document differs from the one without the argument (the argument reached the picture),
//              or the door answers differently by name
//   named      the row is drawn and a note names the argument
//   withheld   the row is not drawn and the reason names the argument
//   harmless   nothing changes and nothing is said, and the reason it is harmless is written here
//   unread-both  nothing changes and nothing is said, ON EITHER LANE: a known gap of both (its reason written
//              here), kept out of this lane's notes so one script has one answer. One change for both lanes.
//
// So an argument added to a signature, or one a later change stops carrying, has to be given a class to pass.
// ⛔ And no argument the HOST translation names as not carried (`pine:chart-only`) may be `harmless` or
// `unread-both` here: what the host lane names, this lane honours, names or withholds.
//
// `fill` is not in the table: this lane draws no fill between two plots and says so for the call as a whole
// (pinned below). A candle / bar has its own reader and its own rail (`runtimeCandlePresentation`).
import { describe, it, expect, vi, afterEach } from 'vitest'

import { memberPaneDefinition, __forceRuntimeLaneForTests } from './memberPaneDefinition'
import { outputDrawArgsOf, outputDrawArgPlan, DRAW_ARGS } from './outputDrawArgs'
import { translatePine } from '../../engine/ast/pine'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../../engine/runtimeKill'

afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __forceRuntimeLaneForTests(false) })

const H = '//@version=5\nindicator("Args")\n'

function runtimeDoor(source) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  __forceRuntimeLaneForTests(true)
  return memberPaneDefinition({ source, id: 'u_member-pane-args', name: 'args' })
}
/** The door's answer in a form two scripts can be compared by: the document without its source, and its notes. */
function answer(source) {
  const d = runtimeDoor(source)
  if (!d.ok) return { ok: false, declined: d.runtimeDeclined ? d.runtimeDeclined.code : null, why: d.runtimeDeclined ? d.runtimeDeclined.why || d.runtimeDeclined.reason : null }
  const def = JSON.parse(JSON.stringify(d.definition))
  delete def.compute
  delete def.meta
  return {
    ok: true,
    lane: d.lane,
    doc: JSON.stringify(def),
    rows: (d.definition.plots || []).filter((p) => p.hidden !== true).map((p) => p.label),
    notes: (d.notes || []).map((n) => `${n.name}: ${n.note}`),
  }
}

/** Read by neither lane and named by neither. Not harmless: each is a difference from TradingView's picture. */
const UNREAD_BOTH = {
  join: 'TradingView joins the points of a circles / cross style with a line (on a line style it does nothing); both lanes draw the points only',
  textcolor: 'TradingView colours a marker\'s text with it; both lanes draw the text in the marker\'s own colour',
  force_overlay: 'TradingView draws the plot over the main chart; both lanes draw it in the script\'s own pane',
}

const HARMLESS = {
  editable: 'whether TradingView lets the style be edited in its Settings dialog: no part of the picture',
  format: 'how TradingView prints the number in its status line and scale: the plot is the same',
  precision: 'how many decimals TradingView prints: the plot is the same',
  histbase: 'the base of a histogram / columns / area style; on the line style asked here it draws nothing (carried on a histogram: pinned below)',
}

/** call → [the script up to the call's last positional argument, the row's title, {argument: [value, class]}] */
const TABLE = {
  plot: ['plot(close, "P"', 'P', {
    color: ['color.red', 'carried'],
    linewidth: ['3', 'carried'],
    style: ['plot.style_circles', 'carried'],
    trackprice: ['true', 'named'],
    histbase: ['2', 'harmless'],
    offset: ['-2', 'carried'],
    join: ['true', 'unread-both'],
    editable: ['false', 'harmless'],
    show_last: ['3', 'carried'],
    display: ['display.data_window', 'carried'],
    // a plot's `format.percent` is carried on both lanes (the row's readout and scale print a percent); on a marker it prints nothing
    format: ['format.percent', 'carried'],
    precision: ['1', 'harmless'],
    force_overlay: ['true', 'unread-both'],
    linestyle: ['plot.linestyle_dashed', 'carried'],
  }],
  plotshape: ['plotshape(close > open, "S"', 'S', {
    style: ['shape.circle', 'carried'],
    location: ['location.top', 'carried'],
    color: ['color.red', 'carried'],
    offset: ['-2', 'carried'],
    text: ['"x"', 'carried'],
    textcolor: ['color.blue', 'unread-both'],
    editable: ['false', 'harmless'],
    size: ['size.large', 'carried'],
    show_last: ['3', 'carried'],
    display: ['display.none', 'carried'],
    format: ['format.percent', 'harmless'],
    precision: ['1', 'harmless'],
    force_overlay: ['true', 'unread-both'],
  }],
  plotchar: ['plotchar(close > open, "C"', 'C', {
    char: ['"x"', 'carried'],
    location: ['location.top', 'carried'],
    color: ['color.red', 'carried'],
    offset: ['-2', 'carried'],
    text: ['"x"', 'carried'],
    textcolor: ['color.blue', 'unread-both'],
    editable: ['false', 'harmless'],
    size: ['size.large', 'carried'],
    show_last: ['3', 'carried'],
    display: ['display.none', 'carried'],
    format: ['format.percent', 'harmless'],
    precision: ['1', 'harmless'],
    force_overlay: ['true', 'unread-both'],
  }],
  hline: ['plot(close, "P")\nhline(50, "H"', 'P', {
    color: ['color.red', 'carried'],
    linestyle: ['hline.style_dotted', 'carried'],
    linewidth: ['3', 'carried'],
    editable: ['false', 'harmless'],
    display: ['display.none', 'carried'],
  }],
  bgcolor: ['plot(close, "P")\nbgcolor(close > open ? color.green : na', 'P', {
    offset: ['-2', 'carried'],
    editable: ['false', 'harmless'],
    show_last: ['3', 'carried'],
    title: ['"B"', 'carried'],
    display: ['display.none', 'carried'],
    force_overlay: ['true', 'carried'],
  }],
  barcolor: ['plot(close, "P")\nbarcolor(close > open ? color.green : na', 'P', {
    offset: ['-2', 'carried'],
    editable: ['false', 'harmless'],
    show_last: ['3', 'carried'],
    title: ['"B"', 'carried'],
    display: ['display.none', 'carried'],
  }],
}

describe('every argument of every output call has a class, and the door keeps to it', () => {
  it('the table is not vacuous, and every harmless argument has its reason written', () => {
    const all = Object.values(TABLE).flatMap(([, , args]) => Object.entries(args))
    expect(all.length).toBe(56)
    // (engine 125) no argument of the table is withheld with a value this lane reads: a `show_last` window that folds is
    // carried. The withheld class is pinned below, on a window that does not fold.
    for (const cls of ['carried', 'named', 'harmless', 'unread-both']) expect(all.filter(([, [, c]]) => c === cls).length).toBeGreaterThan(0)
    for (const [arg, [, cls]] of all) if (cls === 'unread-both') expect(UNREAD_BOTH[arg], `${arg} has no reason`).toBeTruthy()
    for (const [, [, cls]] of all) expect(['carried', 'named', 'withheld', 'harmless', 'unread-both']).toContain(cls)
    for (const [arg, [, cls]] of all) if (cls === 'harmless') expect(HARMLESS[arg], `${arg} is called harmless with no reason`).toBeTruthy()
  })

  for (const [call, [head, title, args]] of Object.entries(TABLE)) {
    for (const [arg, [value, cls]] of Object.entries(args)) {
      it(`${call}(${arg} =): ${cls}`, () => {
        const base = answer(`${H}${head})\n`)
        expect(base.ok, 'the call without the argument is drawn on this lane').toBe(true)
        expect(base.lane).toBe('runtime')
        expect(base.rows).toContain(title)
        const got = answer(`${H}${head}, ${arg} = ${value})\n`)
        const said = got.ok ? got.notes.filter((n) => !base.notes.includes(n)) : []
        if (cls === 'harmless' || cls === 'unread-both') {
          expect(got.ok).toBe(true)
          expect(got.doc).toBe(base.doc)
          expect(said).toEqual([])
        } else if (cls === 'named') {
          expect(got.ok).toBe(true)
          expect(got.rows).toContain(title)
          expect(said.some((n) => n.includes(`\`${arg}\``) && n.includes(`\`${title}\` is drawn, with one difference`))).toBe(true)
        } else if (cls === 'withheld') {
          // the only row of these scripts: with it withheld the lane declines, and the reason names the argument
          expect(got.ok).toBe(false)
          expect(got.declined).toBe('runtime:withheld-all')
          expect(String(got.why)).toContain(`\`${arg}\``)
        } else {
          // carried: the picture (or the answer) is not the one without the argument
          if (got.ok) expect(got.doc).not.toBe(base.doc)
          else expect(typeof got.declined).toBe('string')
        }
      })
    }
  }

  it('⛔ no argument the host translation names as not carried is harmless here', () => {
    let named = 0
    for (const [call, [head, , args]] of Object.entries(TABLE)) {
      for (const [arg, [value, cls]] of Object.entries(args)) {
        const t = translatePine(`${H}${head}, ${arg} = ${value})\n`, { strict: true })
        const hostNames = (t.notes || []).some((n) => n && n.code === 'pine:chart-only' && String(n.message).startsWith(`\`${arg} =\` on \`${call}\``))
        if (!hostNames) continue
        named += 1
        expect(['carried', 'named', 'withheld'], `${call}(${arg} =) is named by the host translation`).toContain(cls)
      }
    }
    // `trackprice` on plot (a `show_last` that folds is carried by the host translation since engine 125, and named no
    // longer): the control that the loop reads the notes
    expect(named).toBeGreaterThanOrEqual(1)
  })
})

describe('the rows beside a withheld one are still drawn, and the withheld one is named', () => {
  // (engine 125) a window the host translation reads is CARRIED: the row is drawn on its last bars. A window it cannot
  // read (one that changes bar by bar) is on no record, and the row is withheld by name as before.
  const UNREAD = 'close > open ? 3 : 5'

  it('two plots, one written with a `show_last` this pane cannot read: one row, one sentence', () => {
    const d = runtimeDoor(`${H}plot(close, "Whole")\nplot(open, "Tail", show_last = ${UNREAD})\n`)
    expect(d.ok).toBe(true)
    expect((d.definition.plots || []).filter((p) => p.hidden !== true).map((p) => p.label)).toEqual(['Whole'])
    const note = (d.notes || []).find((n) => n.name === 'Tail')
    expect(note.note).toBe('`Tail` is not drawn: its `show_last` draws it on the last bars only on TradingView, and the window is not a number this pane can read. '
      + 'Nothing is drawn for it rather than a guess.')
  })

  for (const [call, head] of [['plot', 'plot(close, "Only"'], ['plotshape', 'plotshape(close > open, "Only"'], ['plotchar', 'plotchar(close > open, "Only"']]) {
    it(`${call}: the only row, with a window this pane cannot read, is withheld and the lane declines by the argument's name`, () => {
      const got = answer(`${H}${head}, show_last = ${UNREAD})\n`)
      expect(got.ok).toBe(false)
      expect(got.declined).toBe('runtime:withheld-all')
      expect(String(got.why)).toContain('`show_last`')
    })
  }

  it('two plots, one written with `show_last = 5`: both rows, and the window is on its row', () => {
    const d = runtimeDoor(`${H}plot(close, "Whole")\nplot(open, "Tail", show_last = 5)\n`)
    expect(d.ok).toBe(true)
    const rows = (d.definition.plots || []).filter((p) => p.hidden !== true)
    expect(rows.map((p) => p.label)).toEqual(['Whole', 'Tail'])
    expect(rows.map((p) => p.showLast)).toEqual([undefined, 5])
    expect((d.notes || []).some((n) => /`show_last`/.test(n.note))).toBe(false)
  })

  it('a constant written with `show_last` is not a line across the chart (the case that found this): one bar of it', () => {
    const d = runtimeDoor(`${H}plot(close, "Whole")\nplot(1, "Level", show_last = 1)\n`)
    const rows = (d.definition.plots || []).filter((p) => p.hidden !== true)
    expect(rows.map((p) => p.label)).toEqual(['Whole', 'Level'])
    expect(rows[1].showLast).toBe(1)
  })

  it('`trackprice = false` adds no line on TradingView either, and says nothing', () => {
    expect(answer(`${H}plot(close, "P", trackprice = false)\n`).notes).toEqual(answer(`${H}plot(close, "P")\n`).notes)
  })

  it('a row with no title is named as its withheld neighbours are (`plot 2`), never by a bare call name twice', () => {
    const d = runtimeDoor(`${H}plot(close)\nplot(open, trackprice = true)\nplot(low, trackprice = true)\n`)
    expect(d.ok).toBe(true)
    const said = (d.notes || []).filter((n) => /`trackprice`/.test(n.note)).map((n) => n.name)
    expect(said.length).toBe(2)
    expect(new Set(said).size).toBe(2)
  })

  it('`join` on a circles style, where TradingView draws the joining line: the same document, and no word (unread by both)', () => {
    const a = answer(`${H}plot(close, "P", style = plot.style_circles)\n`)
    const b = answer(`${H}plot(close, "P", style = plot.style_circles, join = true)\n`)
    expect(b.doc).toBe(a.doc)
    expect(b.notes).toEqual(a.notes)
  })

  it('`histbase` is carried where it draws: a histogram grows from it', () => {
    const a = answer(`${H}plot(close, "P", style = plot.style_histogram)\n`)
    const b = answer(`${H}plot(close, "P", style = plot.style_histogram, histbase = 2)\n`)
    expect(b.doc).not.toBe(a.doc)
  })

  it('a fill whose argument moves it is named on its line, with the argument (engine 129: a plain one is drawn)', () => {
    const d = runtimeDoor(`${H}a = plot(close, "A1")\nb = plot(open, "B1")\nfill(a, b, color.new(color.blue, 80), show_last = 3)\n`)
    expect(d.ok).toBe(true)
    const said = (d.notes || []).filter((n) => /^`fill` \(line 5\) is not drawn: it writes `show_last`/.test(n.note))
    expect(said).toHaveLength(1)
    expect(d.definition.plots.filter((p) => p.fill)).toEqual([])
  })
})

describe('outputDrawArgsOf: the reader of the source', () => {
  const at = (src) => outputDrawArgsOf(src).map((r) => `${r.call}.${r.arg}=${r.value}@${r.line}:${r.column} call@${r.callLine}:${r.callColumn}`)

  it('a call over several lines, an assigned call, and two calls on one line', () => {
    expect(at('plot(close, "A",\n     show_last = 3)\np = plot(open, trackprice = true)\nplot(low), plot(high, "C", show_last = 2)\n')).toEqual([
      'plot.show_last=3@2:6 call@1:1',
      'plot.trackprice=true@3:16 call@3:5',
      'plot.show_last=2@4:28 call@4:12',
    ])
  })

  it('not a word in a text or a comment, not an argument of an inner call, not another function\'s argument', () => {
    expect(at('plot(close, "show_last = 3") // show_last = 4\nplot(f(x, show_last = 1))\nmine(close, show_last = 2)\nmy.plot(close, show_last = 2)\nplot(close, show_last == 3 ? 1 : 2)\n')).toEqual([])
  })

  it('a value with its own brackets and commas is read whole', () => {
    expect(at('plot(close, show_last = math.max(1, n), title = "t")\n')).toEqual(['plot.show_last=math.max(1, n)@1:13 call@1:1'])
  })

  it('every argument it reads has a rule', () => {
    // ⛔ exactly the two the host translation names (`pine.js::OUTPUT_PRESENTATION_UNCARRIED`)
    expect(Object.keys(DRAW_ARGS).sort()).toEqual(['show_last', 'trackprice'])
    expect(Object.entries(DRAW_ARGS).filter(([, x]) => x.effect === 'withheld').map(([k]) => k)).toEqual(['show_last'])
    for (const spec of Object.values(DRAW_ARGS)) expect(['withheld', 'named']).toContain(spec.effect)
  })
})

describe('outputDrawArgPlan: which row an argument belongs to', () => {
  const outs = [{ kind: 'plot', title: 'A', line: 1, column: 1 }, { kind: 'plot', title: 'B', line: 2, column: 1 }, { kind: 'plot', title: 'C', line: 2, column: 12 }]

  it('by the call\'s own place: the second call on a line, never the first', () => {
    const plan = outputDrawArgPlan('plot(close, "A")\nplot(low), plot(high, "C", show_last = 2)\n', outs)
    expect([...plan.withheld.keys()].map((o) => o.title)).toEqual(['C'])
    expect(plan.unplaced).toEqual([])
  })

  it('(engine 125) a row whose record carries the window is not withheld; a window of the wrong kind still is', () => {
    const src = 'plot(close, "A")\nplot(low), plot(high, "C", show_last = 2)\n'
    const carried = outs.map((o) => (o.title === 'C' ? { ...o, showLast: 2 } : o))
    expect(outputDrawArgPlan(src, carried).withheld.size).toBe(0)
    expect(outputDrawArgPlan(src, carried).unplaced).toEqual([])
    for (const bad of [-1, 2.5, '2', null, true]) {
      const plan = outputDrawArgPlan(src, outs.map((o) => (o.title === 'C' ? { ...o, showLast: bad } : o)))
      expect([...plan.withheld.keys()].map((o) => o.title), String(bad)).toEqual(['C'])
    }
  })

  it('a call no output record stands for is not pinned on a neighbour: it is unplaced', () => {
    const plan = outputDrawArgPlan('plot(close, "A")\nplot(low)\nplot(high, show_last = 2)\n', outs)
    expect(plan.withheld.size).toBe(0)
    expect(plan.unplaced.map((u) => `${u.call}.${u.arg}@${u.line}`)).toEqual(['plot.show_last@3'])
    expect(plan.unplaced[0].withholds).toBe(true)
    expect(outputDrawArgPlan('plot(close, "A")\nplot(low)\nplot(high, trackprice = true)\n', outs).unplaced[0].withholds).toBe(false)
  })

  // ⛔ The door declines by name (`runtime:output-argument`) when a withholding argument is unplaced. No script written
  // for this file reaches that line through the door (a plot the host walk does not record is declined earlier, as the
  // two lanes disagreeing on the outputs), so it is a fail-closed branch, pinned here at the plan only.
})
