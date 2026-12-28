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
