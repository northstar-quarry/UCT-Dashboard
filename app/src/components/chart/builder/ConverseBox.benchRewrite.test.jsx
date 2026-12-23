// app/src/components/chart/builder/ConverseBox.benchRewrite.test.jsx
//
// ⭐⭐ (2026-12-22, rig idea M009, review of #6033) THE BUILDER'S OWN DESCRIBE BOX MEETS A BENCH REWRITE TOO, AND TREATS IT AS
// THE DOCK DOES. The box asks for scripts in the start view of a new indicator (`opensScripts`: `startWell && !editing`),
// and the start view can hold a formula: "‹" from the editor goes back to it with the draft still on this box's bench
// (`BuilderSheet` `backToStart`, the same element, never remounted). So an edit sent there can be answered with the bench
// written again as a JavaScript indicator (`replaces_bench`). ⚰️ The box drew the formula and offered the script to add
// beside it, under the door's line saying it takes the indicator's place.
// Now, through the dock's own functions (`benchAfterScript`, `undoTurn`, `originalBehind`, `currentScriptOf`): the script
// takes the formula's place in the preview, "Keep the original" and Undo put the formula back, a follow-up carries the
// script, and an unmarked script still stays beside the formula. The door is a stub; the sandbox, the engine and the box
// are real.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { _resetSessions } from './authoring/conversationSessions'
import { converseBody } from './authoring/converseClient'
import { ORIGINAL_BACK_LINE } from './authoring/authoringSession'
import { TOOK_PLACE_NOTE } from './studio/benchReplace'

vi.mock('./editor/PreviewPane', () => ({
  default: (p) => (p.definition
    ? <div data-testid="converse-preview" data-kind={(p.definition.compute && p.definition.compute.kind) || ''}
      data-source={(p.definition.compute && p.definition.compute.source) || ''} />
    : null),
}))

import ConverseBox from './ConverseBox'

/** The door's own line, read from the door (so this test follows any rewording of it). */
function benchRewrittenLine() {
  const src = fs.readFileSync(path.resolve(process.cwd(), '../api/services/definition_conversation.py'), 'utf8')
  const m = src.match(/\nBENCH_REWRITTEN_LINE = \(([\s\S]*?)\)\n/)
  if (!m) throw new Error('BENCH_REWRITTEN_LINE not found')
  return [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join('')
}
const LINE = benchRewrittenLine()

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17, 18, 17, 19, 20, 21]
const CHART = { bars: closes.map((c, i) => ({ t: Date.UTC(2026, 0, 5 + i), o: c, h: c + 1, l: c - 1, c, v: 1000 })), ctx: {} }
const script = (n) => `indicator({ name: 'ATR stop', pane: 'price',
  outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } },
  compute(bar) { return { stop: bar.ta.sma('close', ${n}) } } })`
const tree = { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }
const formula = (state) => ({ ok: true, disposition: 'change', turn: 'patch', reply: 'Built a trailing stop.', notUnderstood: [], unavailable: [],
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: state.revision, disposition: 'change', reply: '', assumptions: [],
    ops: [{ op: 'create', name: 'Trailing stop', placement: 'price', outputs: [{ key: 'stop', label: 'Stop', tree }] }] } })
const js = (source, marks = {}, reply = `Written again as a script. ${LINE}`) => ({ ok: true, turn: 'js', disposition: 'answer', reply,
  script: { source, name: 'ATR stop', ...marks }, notUnderstood: [], unavailable: [] })

/** The door: a formula while the bench is empty and nothing is carried, else the answers in order. */
function door(...answers) {
  return vi.fn(async (args) => (!args.state.working && !args.script ? formula(args.state) : answers.shift()))
}
function mount(converse) {
  render(<ConverseBox sym="AAPL" tf="D" variant="start" converse={converse} onOpenScript={vi.fn()} onAttachScript={vi.fn(async () => ({ ok: true }))}
    engineChart={CHART} sessionKey={null} />)
}
async function say(text) {
  const before = document.querySelectorAll('[data-role="uct"]').length
  fireEvent.change(screen.getByLabelText(/^Describe it$|^Change it$/), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('converse-send')) })
  await waitFor(() => expect(document.querySelectorAll('[data-role="uct"]').length).toBeGreaterThan(before), { timeout: 30_000 })
}
const preview = () => screen.queryByTestId('converse-preview')
const text = () => screen.getByTestId('converse-transcript').textContent
const count = (hay, needle) => hay.split(needle).length - 1

afterEach(() => { cleanup(); clearUserDefinitions(); _resetSessions() })

describe('a bench rewrite in the builder\'s Describe box', () => {
  it('IS REACHABLE: with a formula on this box\'s bench in the start view, the box tells the door it takes a JavaScript script', async () => {
    const converse = door(js(script(5), { replacesBench: true }))
    mount(converse)
    await say('a trailing stop')
    await say('make the stop two ATRs')
    const second = converse.mock.calls[1][0]
    expect(second.state.working).toBeTruthy()                             // the formula is on the bench
    expect(second.gateCtx.showsScripts).toBe(true)
    expect(converseBody({ message: 'x', state: second.state, gateCtx: second.gateCtx }).accepts).toContain('js')
  }, 60_000)

  it('THE CASE: the script takes the formula\'s place (one preview, the script), the line is said once, and the way back is offered', async () => {
    mount(door(js(script(5), { replacesBench: true })))
    await say('a trailing stop')
    expect(preview().dataset.kind).toBe('ast')
    await say('make the stop two ATRs')
    expect(screen.getAllByTestId('converse-preview')).toHaveLength(1)
    expect(preview().dataset.kind).toBe('script')
    expect(preview().dataset.source).toBe(script(5))
    expect(screen.queryByTestId('converse-readback')).toBeNull()          // no formula on the bench any more
    expect(count(text(), LINE)).toBe(1)
    expect(screen.getByTestId('converse-js-took-place').textContent).toBe(TOOK_PLACE_NOTE)
    expect(screen.getByTestId('converse-keep-original').disabled).toBe(false)
  }, 60_000)

  it('"Keep the original" and Undo put the formula back, and the script is no longer drawn', async () => {
    for (const how of ['converse-keep-original', 'converse-undo']) {
      mount(door(js(script(5), { replacesBench: true })))
      await say('a trailing stop')
      await say('make the stop two ATRs')
      await act(async () => { fireEvent.click(screen.getByTestId(how)) })
      expect(preview().dataset.kind).toBe('ast')
      expect(screen.getByTestId('converse-readback')).toBeTruthy()
      expect(text()).toContain(ORIGINAL_BACK_LINE)
      expect(screen.queryByTestId('converse-keep-original')).toBeNull()
      expect(screen.queryByTestId('converse-js-took-place')).toBeNull()
      cleanup(); _resetSessions()
    }
  }, 120_000)

  it('a typed "undo" does the same, with no call', async () => {
    const converse = door(js(script(5), { replacesBench: true }))
    mount(converse)
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await say('undo')
    expect(converse).toHaveBeenCalledTimes(2)
    expect(preview().dataset.kind).toBe('ast')
    expect(text()).toContain(ORIGINAL_BACK_LINE)
  }, 60_000)

  it('a follow-up carries the script and changes it: still one preview, the edited script, no second rewrite', async () => {
    const converse = door(js(script(5), { replacesBench: true }), js(script(7), {}, 'Changed the stop.'))
    mount(converse)
    await say('a trailing stop')
    await say('make the stop two ATRs')
    await say('make it three')
    const third = converse.mock.calls[2][0]
    expect(third.state.working).toBeNull()
    expect(third.script).toMatchObject({ lane: 'js', source: script(5), replacesBench: true })
    expect(converseBody({ message: 'x', state: third.state, gateCtx: third.gateCtx, script: third.script }).script)
      .toMatchObject({ lane: 'js', replaces_bench: true })
    expect(screen.getAllByTestId('converse-preview')).toHaveLength(1)
    expect(preview().dataset.source).toBe(script(7))
    expect(count(text(), LINE)).toBe(1)
    expect(screen.getAllByTestId('converse-keep-original')).toHaveLength(1)
  }, 90_000)

  it('CONTROL: a script without the mark stays beside the formula, as before', async () => {
    mount(door(js(script(5), {}, 'An indicator of its own.')))
    await say('a trailing stop')
    await say('add a stop line as its own indicator')
    expect(preview().dataset.kind).toBe('ast')
    expect(screen.getByTestId('converse-readback')).toBeTruthy()
    expect(screen.getByTestId('converse-js-add')).toBeTruthy()
    expect(screen.queryByTestId('converse-keep-original')).toBeNull()
    expect(screen.queryByTestId('converse-js-took-place')).toBeNull()
  }, 60_000)

  it('CONTROL: a replacement the sandbox cannot run leaves the formula drawn', async () => {
    const broken = "indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })"
    mount(door(js(broken, { replacesBench: true }), js(broken, { replacesBench: true }), js(broken, { replacesBench: true }), js(broken, { replacesBench: true })))
    await say('a trailing stop')
    await say('make the stop two ATRs')
    expect(screen.getByTestId('converse-js').dataset.runs).toBe('false')
    expect(preview().dataset.kind).toBe('ast')
    expect(screen.queryByTestId('converse-keep-original')).toBeNull()
  }, 60_000)
})
