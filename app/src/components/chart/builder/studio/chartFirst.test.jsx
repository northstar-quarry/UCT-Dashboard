// (2026-12-25, speed census) CHART FIRST, IN THE REAL DOCK. The door says the program a turn will answer with before its
// words are checked; the dock draws it then as a provisional preview, says the stage the server is in, and when the turn
// ends the answer is taken exactly as before. On an error, another program, a Stop or a closed dock the provisional
// drawing goes, and nothing is ever saved. The door is a stub that speaks the way the stream door does.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ saved: [], drawn: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc) => { store.saved.push(doc); return { ok: true, row: { def_id: 'u_00000000c001', version: 1, rev: 1 } } }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))
// what reaches the chart: every install and removal of the dock's preview, in order
vi.mock('./previewChannel', async (orig) => {
  const real = await orig()
  return { ...real,
    installPreview: vi.fn((o) => { store.drawn.push({ op: 'install', source: o.definition.compute && o.definition.compute.source, description: o.definition.meta && o.definition.meta.description }) }),
    removePreview: vi.fn(() => { store.drawn.push({ op: 'remove' }) }) }
})
// the sandbox is the browser's; here it says every program runs (except one named BROKEN)
vi.mock('../authoring/jsScriptAnswer', async (orig) => {
  const real = await orig()
  const runs = (source) => !source.includes('BROKEN')
  return { ...real,
    checkJs: vi.fn(async (source) => (runs(source) ? { ok: true, meta: JS_META } : { ok: false, error: 'it threw' })),
    settleJs: vi.fn(async (res) => {
      const definition = real.definitionFromScript({ source: res.script.source, name: res.script.name, reply: res.reply }, JS_META)
      return { definition, entry: { role: 'uct', kind: 'script-js', said: res.reply, lines: ['Runs on this chart.'],
        jsScript: { source: res.script.source, name: res.script.name, runs: true, definition } } }
    }) }
})

import IndicatorStudio from './IndicatorStudio'
import { STAGE_WORDS, DRAWN_EARLY_NOTE } from './turnStages'
import { WAIT_WORKING } from './waitWords'
import { drawsEarly } from './earlyDraw'

const JS_META = { name: 'Stop line', pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } } }
const src = (n) => `indicator({ name: 'Stop line', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: ${n} } } })`
const answer = (source, reply = 'A red stop line under price.') => ({ ok: true, disposition: 'answer', turn: 'js', reply,
  script: { name: 'Stop line', source, data: [], round: 0 }, envelope: { ops: [], disposition: 'answer', reply },
  notUnderstood: [], unavailable: [] })

function bars(n = 60) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}

/** A door that says `said` (events), then waits for the test to let it answer with `final`. */
function door() {
  let release
  const gate = new Promise((r) => { release = r })
  const asked = []
  const converse = vi.fn(async (args) => {
    asked.push(args)
    if (asked.length > 1) return answer(src(1))
    for (const e of ctl.said) args.onEvent && args.onEvent(e)
    const final = await gate
    return final
  })
  const ctl = { said: [], converse, asked, answer: (final) => release(final) }
  return ctl
}

function mount(converse, extra = {}) {
  return render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
}
async function ask(words = 'a red stop line 2 ATR under price') {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })   // the sandbox check is a dynamic import
}
const stageNow = () => screen.getByTestId('create-indicator-wait-stage').textContent
const installs = () => store.drawn.filter((d) => d.op === 'install')
/** The early drawing is made after the sandbox's own check (a dynamic import, slow the first time): wait for it. */
const drawnEarly = () => waitFor(() => expect(installs().length).toBe(1))
/** The answer is taken after its own sandbox check: wait until the wait has gone. */
const answered = () => waitFor(() => expect(screen.queryByTestId('create-indicator-wait-stage')).toBeNull())

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; store.saved = []; store.drawn = [] })

describe('the stage line, from what the door says', () => {
  it('says the stage the server names, and the usual line when it names none', async () => {
    const d = door()
    d.said = []
    mount(d.converse)
    await ask()
    expect(stageNow()).toBe(WAIT_WORKING)                        // no event: the wait says what it always said
    expect(typeof d.asked[0].onEvent).toBe('function')           // ...though the dock asked to hear the turn
    await act(async () => { d.asked[0].onEvent({ event: 'stage', stage: 'writing' }) })
    expect(stageNow()).toBe(STAGE_WORDS.writing)
    await act(async () => { d.asked[0].onEvent({ event: 'stage', stage: 'fixing' }) })
    expect(stageNow()).toBe('Fixing a problem the test found')
    await act(async () => { d.asked[0].onEvent({ event: 'stage', stage: 'pondering' }) })   // not a stage this build knows
    expect(stageNow()).toBe('Fixing a problem the test found')
    await act(async () => { d.answer(answer(src(1))) })
    await answered()
  })
})

describe('chart first', () => {
  it('draws the program when the door says it, then takes the answer as before (the same program, its words)', async () => {
    const d = door()
    d.said = [{ event: 'stage', stage: 'writing' }, { event: 'stage', stage: 'testing' },
      { event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } },
      { event: 'stage', stage: 'checking' }]
    mount(d.converse)
    await ask()
    await drawnEarly()
    expect(installs().map((i) => i.source)).toEqual([src(1)])     // drawn before the answer
    expect(installs()[0].description).toBe('')                   // with no words yet
    expect(stageNow()).toBe(STAGE_WORDS.checking)
    expect(screen.getByTestId('create-indicator-working').dataset.drawn).toBe('true')
    expect(document.body.textContent).toContain(DRAWN_EARLY_NOTE)
    await act(async () => { d.answer(answer(src(1))) })
    await answered()
    const last = installs()[installs().length - 1]
    expect(last.source).toBe(src(1))
    expect(last.description).toBe('A red stop line under price.') // the answer's own drawing, words and all
    expect(store.drawn[store.drawn.length - 1].op).toBe('install')
    expect(store.saved).toEqual([])                               // nothing saved, early or late
  })

  it('an answer with ANOTHER program withdraws the early drawing: only the answer’s program is drawn after it', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } }]
    mount(d.converse)
    await ask()
    await drawnEarly()
    expect(installs().map((i) => i.source)).toEqual([src(1)])
    const before = store.drawn.length
    await act(async () => { d.answer(answer(src(2))) })
    await answered()
    await waitFor(() => expect(installs().length).toBe(2))
    const after = store.drawn.slice(before)
    expect(after.filter((x) => x.op === 'install').map((x) => x.source)).toEqual([src(2)])
    expect(store.saved).toEqual([])
  })

  it('an error answer withdraws it: the chart is left with no preview', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } }]
    mount(d.converse)
    await ask()
    await drawnEarly()
    await act(async () => { d.answer({ ok: false, gate: 'http:500', reason: 'The UCT Agent could not answer (500).', notUnderstood: [], unavailable: [] }) })
    await answered()
    expect(store.drawn[store.drawn.length - 1].op).toBe('remove')
    expect(installs().length).toBe(1)
    expect(store.saved).toEqual([])
  })

  it('a lost stream asked again ("reset") withdraws it at once', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } }]
    mount(d.converse)
    await ask()
    await drawnEarly()
    await act(async () => { d.asked[0].onEvent({ event: 'reset' }) })
    expect(store.drawn[store.drawn.length - 1].op).toBe('remove')
    expect(screen.getByTestId('create-indicator-working').dataset.drawn).toBe('false')
    await act(async () => { d.answer(answer(src(1))) })
  })

  it('Stop withdraws it, and what the door answers later is never drawn', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } }]
    mount(d.converse)
    await ask()
    await drawnEarly()
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-stop')) })
    expect(store.drawn[store.drawn.length - 1].op).toBe('remove')
    const before = installs().length
    await act(async () => { d.answer(answer(src(1))) })
    await act(async () => {})
    expect(installs().length).toBe(before)
    expect(store.saved).toEqual([])
  })

  it('a closed dock takes the early drawing with it', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1), data: [], round: 0 } }]
    const view = mount(d.converse)
    await ask()
    await drawnEarly()
    view.unmount()
    expect(store.drawn[store.drawn.length - 1].op).toBe('remove')
    await act(async () => { d.answer(answer(src(1))) })
    expect(store.saved).toEqual([])
  })

  it('CONTROL: a program this chart cannot run is not drawn early', async () => {
    const d = door()
    d.said = [{ event: 'program_ready', turn: 'js', script: { name: 'Stop line', source: src(1) + ' // BROKEN', data: [], round: 0 } }]
    mount(d.converse)
    await ask()
    const { checkJs } = await import('../authoring/jsScriptAnswer')
    await waitFor(() => expect(checkJs).toHaveBeenCalled())
    for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(installs()).toEqual([])
    await act(async () => { d.answer(answer(src(1))) })
  })

  it('CONTROL: an event after the turn ended draws nothing', async () => {
    const d = door()
    mount(d.converse)
    await ask()
    await act(async () => { d.answer(answer(src(1))) })
    await answered()
    const before = store.drawn.length
    await act(async () => { d.asked[0].onEvent({ event: 'program_ready', turn: 'js', script: { name: 'x', source: src(9), data: [], round: 0 } }) })
    for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(store.drawn.slice(before).filter((x) => x.op === 'install' && x.source === src(9))).toEqual([])
  })
})

describe('where the dock draws early', () => {
  const chartOf = () => ({})
  it('only a turn with nothing built, no picture and not "as new", with the switch on', () => {
    expect(drawsEarly({ before: { working: null }, chartOf, env: {} })).toBe(true)
    expect(drawsEarly({ before: { working: { id: 'f' } }, chartOf, env: {} })).toBe(false)       // a formula on the bench
    expect(drawsEarly({ before: { working: null }, script: { lane: 'js', source: 'x' }, chartOf, env: {} })).toBe(false)
    expect(drawsEarly({ before: { working: null }, picture: { name: 'p' }, chartOf, env: {} })).toBe(false)
    expect(drawsEarly({ before: { working: null }, asNew: true, chartOf, env: {} })).toBe(false)
    expect(drawsEarly({ before: { working: null }, chartOf: null, env: {} })).toBe(false)
    expect(drawsEarly({ before: { working: null }, chartOf, env: { VITE_DOOR_TURN_STREAM: '0' } })).toBe(false)
  })
})
