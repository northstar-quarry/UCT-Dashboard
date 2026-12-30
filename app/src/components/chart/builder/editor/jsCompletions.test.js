// app/src/components/chart/builder/editor/jsCompletions.test.js
import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { jsCompletionSource } from './jsCompletions'
import TABLE from '../../engine/jsLane/helperTable.json'

/** The source's answer with the caret at the `|` in `text`. */
function at(text) {
  const pos = text.indexOf('|')
  const doc = text.replace('|', '')
  return jsCompletionSource()(new CompletionContext(EditorState.create({ doc }), pos, false))
}
const labels = (r) => r.options.map((o) => o.label)

describe('completion in a JavaScript indicator', () => {
  it('after `bar.ta.` every helper of the engine’s table is offered, with its arguments', () => {
    const r = at('const a = bar.ta.|')
    expect(labels(r)).toEqual(TABLE.ta.map((row) => row[0].split('(')[0]))
    const sma = r.options.find((o) => o.label === 'sma')
    expect(sma.type).toBe('function')
    expect(sma.detail).toContain('(src, len)')
    expect(sma.detail).toContain('number')
  })
  it('a helper half typed is completed from where its name starts', () => {
    const r = at('const a = bar.ta.rs|')
    expect(r.from).toBe('const a = bar.ta.'.length)
    expect(labels(r)).toContain('rsi')
  })
  it('after `bar.` the members of bar are offered, never the helpers', () => {
    const r = at('  return { v: bar.|')
    expect(labels(r)).toContain('close')
    expect(labels(r)).toContain('past')
    expect(labels(r)).toContain('ta')
    expect(labels(r)).not.toContain('sma')
    expect(r.options.find((o) => o.label === 'close').type).toBe('property')
  })
  it('after `bar.trade.` the backtest calls', () => {
    expect(labels(at('bar.trade.|'))).toContain('enter')
    expect(labels(at('bar.trade.ex|'))).toContain('exit')
  })
  it('inside the quotes of bar.data( the ids of UCT’s data are offered, each with what it is', () => {
    const r = at("const rs = bar.data('EV-F|")
    expect(r.from).toBe("const rs = bar.data('".length)
    const rs = r.options.find((o) => o.label === 'EV-FRR-D0')
    expect(rs).toBeTruthy()
    expect(rs.info.length).toBeGreaterThan(5)
    expect(labels(at('bar.data("|'))).toContain('EV-FSI-D0')
    expect(at("bar.data('X') + foo|")).toBeNull()
  })
  it('⛔ nothing is offered anywhere else: plain words, another object’s members, a word ending in bar', () => {
    expect(at('const leng|')).toBeNull()
    expect(at('foo.ta.|')).toBeNull()
    expect(at('crowbar.|')).toBeNull()
    expect(at('bar|')).toBeNull()
    expect(at('bar.close.|')).toBeNull()
  })
})

// (2026-12-29) the member's own saved indicators, inside the quotes of `bar.use('` and of an entry of `uses: [ ]`
describe('completion of a saved indicator a program uses', () => {
  const SAVED = [
    { def_id: 'u_a', name: 'Slow average', version: 6, usable: true, output: 'average', outputs: ['average'] },
    { def_id: 'u_b', name: 'Gap from average', version: 2, usable: true, output: 'value', outputs: ['value', 'signal'] },
    { def_id: 'u_c', name: 'Pasted one', version: 1, usable: false, why: 'Pasted one is a pasted Pine script; a program can use a formula indicator or a JavaScript indicator' },
    { def_id: 'u_d', name: "Trader's line", version: 1, usable: true, output: 'v', outputs: ['v'] },
  ]
  /** The answer with the caret at `|`, and the editor state it was asked in. */
  async function asked(text, saved = () => SAVED) {
    const pos = text.indexOf('|')
    const state = EditorState.create({ doc: text.replace('|', '') })
    return { state, r: await jsCompletionSource({ saved })(new CompletionContext(state, pos, false)) }
  }
  /** The document after choosing `label`, and where the caret stands. */
  function choose(state, r, label, to) {
    const option = r.options.find((o) => o.label === label)
    if (typeof option.apply === 'string') {
      const tr = state.update({ changes: { from: r.from, to, insert: option.apply } })
      return { doc: tr.state.doc.toString(), option }
    }
    let after = null
    const view = { state, dispatch: (spec) => { after = state.update(spec).state } }
    option.apply(view, option, r.from, to)
    return { doc: after.doc.toString(), caret: after.selection.main.head, option }
  }
  const PROGRAM = (body, head = '') => `indicator({\n  name: 'Mine',${head}\n  outputs: { x: {} },\n  compute(bar) { ${body} },\n})`

  it('⭐ inside bar.use(\' every saved indicator a program can use is offered, and never one it cannot', async () => {
    const { r } = await asked(PROGRAM("return { x: bar.use('|') }"))
    expect(labels(r)).toEqual(['Slow average', 'Gap from average', "Trader's line"])
    const slow = r.options[0]
    expect(slow.detail).toBe('saved indicator, version 6')
    expect(slow.info).toMatch(/Its main output on each bar/)
    expect(r.options[1].info).toMatch(/Another output \(signal\) is read by name/)
  })

  it('⭐ choosing one writes its name AND lists it in uses, so the line reads something', async () => {
    const text = PROGRAM("return { x: bar.use('Sl|') }")
    const { state, r } = await asked(text)
    expect(r.from).toBe(text.indexOf('Sl|'))
    const got = choose(state, r, 'Slow average', text.indexOf('|'))
    expect(got.doc).toBe(PROGRAM("return { x: bar.use('Slow average') }", "").replace("indicator({", "indicator({\n  uses: ['Slow average'],"))
    expect(got.doc.slice(0, got.caret).endsWith("bar.use('Slow average")).toBe(true)        // the caret stays inside the quotes
    // into a list that exists, and into a map
    const listed = await asked(PROGRAM("return { x: bar.use('|') }", "\n  uses: ['Gap from average'],"))
    expect(choose(listed.state, listed.r, 'Slow average', listed.r.from).doc).toContain("uses: ['Gap from average', 'Slow average'],")
    const mapped = await asked(PROGRAM("return { x: bar.use('|') }", "\n  uses: { gap: 'Gap from average' },"))
    expect(choose(mapped.state, mapped.r, 'Slow average', mapped.r.from).doc).toContain("uses: { 'Slow average': 'Slow average', gap: 'Gap from average' },")
  })

  it('the names the program already reads by are offered first, as they are, and choosing one changes nothing else', async () => {
    const text = PROGRAM("return { x: bar.use('|') }", "\n  uses: { gap: 'Gap from average', slow: { indicator: 'Slow average', output: 'average' } },")
    const { state, r } = await asked(text)
    expect(labels(r)).toEqual(['gap', 'slow', 'Slow average', 'Gap from average', "Trader's line"])
    expect(r.options[0].detail).toBe('in uses')
    expect(choose(state, r, 'gap', r.from).doc).toBe(text.replace('|', 'gap'))
    // a name listed in uses: [ ] is the name it is read by: offered once, as declared
    const listed = await asked(PROGRAM("return { x: bar.use('|') }", "\n  uses: ['Slow average'],"))
    expect(labels(listed.r)).toEqual(['Slow average', 'Gap from average', "Trader's line"])
    expect(listed.r.options[0].detail).toBe('in uses')
  })

  it('a name holding the quote it is typed in is written escaped, in the call and in uses', async () => {
    const { state, r } = await asked(PROGRAM("return { x: bar.use('|') }"))
    const got = choose(state, r, "Trader's line", r.from)
    expect(got.doc).toContain("bar.use('Trader\\'s line')")
    expect(got.doc).toContain("uses: ['Trader\\'s line'],")
    const dq = await asked(PROGRAM('return { x: bar.use("|") }'))
    expect(choose(dq.state, dq.r, "Trader's line", dq.r.from).doc).toContain('bar.use("Trader\'s line")')
  })

  it('inside an entry of uses: [ ] the saved indicators not listed yet are offered, and only the name is written', async () => {
    const text = PROGRAM('return { x: 1 }', "\n  uses: ['Slow average', '|'],")
    const { state, r } = await asked(text)
    expect(labels(r)).toEqual(['Gap from average', "Trader's line"])
    expect(choose(state, r, 'Gap from average', r.from).doc).toBe(text.replace('|', 'Gap from average'))
    expect(labels((await asked("indicator({ uses: ['Ga|")).r)).toContain('Gap from average')
    // CONTROL: after the list has closed, nothing
    expect((await asked("indicator({ uses: ['Slow average'], name: '|")).r).toBeNull()
  })

  it('with no saved indicator to offer, or a list that could not be read, nothing is offered and nothing throws', async () => {
    expect((await asked(PROGRAM("return { x: bar.use('|') }"), () => [])).r).toBeNull()
    expect((await asked(PROGRAM("return { x: bar.use('|') }"), () => Promise.reject(new Error('offline')))).r).toBeNull()
    expect((await asked(PROGRAM("return { x: bar.use('|') }"), () => [SAVED[2]])).r).toBeNull()
    // the names it already declares are still offered without the list
    const { r } = await asked(PROGRAM("return { x: bar.use('|') }", "\n  uses: ['Slow average'],"), () => Promise.reject(new Error('offline')))
    expect(labels(r)).toEqual(['Slow average'])
  })

  it('the saved indicator this program is itself is not offered (an indicator cannot use its own saved version)', async () => {
    const mine = (name) => `indicator({\n  name: ${name}, pane: 'own',\n  outputs: { x: {} },\n  compute(bar) { return { x: bar.use('|') } },\n})`
    expect(labels((await asked(mine("'Slow average'"))).r)).toEqual(['Gap from average', "Trader's line"])
    expect(labels((await asked(mine('"  slow AVERAGE "'))).r)).toEqual(['Gap from average', "Trader's line"])      // as the check matches a name
    expect(labels((await asked(mine("'Trader\\'s line'"))).r)).toEqual(['Slow average', 'Gap from average'])
    // CONTROL: another name, or an output's own `name`-like text, hides nothing
    expect(labels((await asked(mine("'Mine'"))).r)).toEqual(['Slow average', 'Gap from average', "Trader's line"])
    const other = "indicator({\n  outputs: { x: { label: 'Slow average' } },\n  compute(bar) { return { x: bar.use('|') } },\n})"
    expect(labels((await asked(other)).r)).toContain('Slow average')
  })

  it('⛔ CONTROL: the other places answer at once, as before, and bar.used( is not bar.use(', async () => {
    const pos = 'bar.ta.'.length
    const r = jsCompletionSource({ saved: () => SAVED })(new CompletionContext(EditorState.create({ doc: 'bar.ta.' }), pos, false))
    expect(typeof r.then).toBe('undefined')
    expect(labels(r)).toContain('sma')
    expect(at("bar.used('|")).toBeNull()
    expect(at("crowbar.use('x') + y|")).toBeNull()
  })
})
