// ⭐ Create Indicator, UI part 2 (2026-12-02), in jsdom with the REAL engine, read-back and preview: undo after a chip
// pick, the Code tab (live status, apply), the mic, the versions list from the card, Save as new, Open in editor for a
// draft, the resizable split and the phone sheet's snap points. The door and the store are stubs.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

const FIRES = { 10: 7, 20: 3, 50: 1 }
vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => {
    const json = JSON.stringify(def.compute || def)
    const n = /"value":50\b/.test(json) ? 50 : /"value":20\b/.test(json) ? 20 : 10
    const hits = FIRES[n]
    const keys = (def.plots || []).map((p) => p.key)
    return { outputs: keys.map((key) => ({ key, values: bars.map((_, i) => (i >= bars.length - hits ? 1 : 0)) })) }
  }
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
const store = vi.hoisted(() => ({ calls: [], n: 0 }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId) => {
    store.calls.push({ doc, defId })
    store.n += 1
    const id = defId || `u_00000000000${store.n}`
    return { ok: true, row: { def_id: id, version: defId ? 3 : 1, rev: 1 } }
  }),
  fetchDefinitionHistory: vi.fn(async () => ({ ok: true, versions: [] })),
}))

import IndicatorStudio from './IndicatorStudio'
import { splitKey } from './studioLayout'

const uarEnvelope = (n) => ({
  contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change',
  ops: [
    { op: 'create', name: 'Undercut and Rally', placement: 'price', primary: 'uar', outputs: [{ key: 'uar', label: 'Undercut and Rally', tree: {
      type: 'op', name: '&&', args: [
        { type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: n }] }] }] },
        { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: n }] }] }] },
      ] } }] },
    { op: 'set_marker', output: 'uar', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'U&R' },
  ],
  assumptions: [{ text: `The prior low is the lowest low of the ${n} bars before this one.` }],
})
const STEM = 'undercut and rally of the prior low'
const uarReply = (n) => ({
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: `Built it on the price chart: a green up arrow under any bar whose low breaks below the lowest low of the prior ${n} bars and that then closes back above that low.`,
  envelope: uarEnvelope(n),
  flips: [{ id: 'term:undercut_and_rally', about: `Undercut and rally: UCT's, The lowest low of the last ${n} bars`,
    choices: [10, 20, 50].filter((m) => m !== n).map((m) => ({ label: `The lowest low of the last ${m} bars`, message: `${STEM}. The lowest low of the last ${m} bars` })) }],
})
const REPLIES = { [STEM]: uarReply(10), [`${STEM}. The lowest low of the last 20 bars`]: uarReply(20) }

function bars(n = 300) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const converse = vi.fn(async ({ message, state }) => {
    const r = REPLIES[message] || { ok: false, gate: 'http:500', reason: '', notUnderstood: [], unavailable: [] }
    return r.envelope ? { ...r, envelope: { ...r.envelope, baseRevision: state ? state.revision : 0 } } : r
  })
  const onClose = vi.fn()
  const onChange = vi.fn()
  const view = render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={onChange} sym="AAPL" tf="D" onPreview={() => {}} onClose={onClose}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { converse, onClose, onChange, ...view }
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
const flipChip = () => screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip')
const count = () => screen.getByTestId('create-indicator-fire-count').dataset.count
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

beforeEach(() => { store.calls.length = 0; store.n = 0; window.localStorage.clear() })
afterEach(() => { cleanup(); registry.clearUserDefinitions(); document.body.innerHTML = '' })

describe('undo after a chip pick (item 8)', () => {
  it('returns to the previous reading, with its gold-dot choice, not to before the build', async () => {
    mount()
    await say(STEM)
    expect(count()).toBe('7')
    fireEvent.click(flipChip())
    await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
    await act(async () => {})
    expect(flipChip().textContent).toBe('the lowest low of the last 20 bars')
    expect(count()).toBe('3')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-strip-undo')) })
    // the previous reading, still built, its choice still offered
    expect(screen.getByTestId('create-indicator-readback')).toBeTruthy()
    expect(count()).toBe('7')
    expect(flipChip().textContent).toBe('the lowest low of the last 10 bars')
    // a second Undo is the one that goes back to before the build
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-strip-undo')) })
    expect(screen.queryByTestId('create-indicator-readback')).toBeNull()
  })
  it('a pick made after that Undo still works (the choice is for the reading on screen)', async () => {
    const { converse } = mount()
    await say(STEM)
    fireEvent.click(flipChip())
    await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-strip-undo')) })
    fireEvent.click(flipChip())
    await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
    await act(async () => {})
    expect(converse.mock.calls.at(-1)[0].message).toBe(`${STEM}. The lowest low of the last 20 bars`)
    expect(count()).toBe('3')
  })
})

describe('Chat and Code over one indicator (item 4)', () => {
  it('the Code tab shows each line, says it is valid, refuses in plain words, and applies as one Undo step', async () => {
    mount()
    await say(STEM)
    const tabs = screen.getByTestId('create-indicator-view-tabs')
    expect(tabs.getAttribute('role')).toBe('tablist')
    fireEvent.click(screen.getByTestId('create-indicator-tab-code'))
    expect(screen.getByTestId('create-indicator-tab-code').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('create-indicator-input')).toBeNull()
    const line = screen.getByTestId('create-indicator-code-line')
    expect(line.value).toMatch(/lowest\(low, 10\)/)
    const status = () => screen.getByTestId('create-indicator-code-status')
    expect(status().dataset.state).toBe('valid')
    expect(status().textContent).toMatch(/^Valid/)
    fireEvent.change(line, { target: { value: 'low < (' } })
    await wait(300)
    expect(status().dataset.state).toBe('invalid')
    expect(status().textContent).toMatch(/could not be read/)
    expect(screen.getByTestId('create-indicator-code-apply').disabled).toBe(true)
    fireEvent.change(line, { target: { value: line.value.replace('low < (', '') || 'x' } })
    fireEvent.change(line, { target: { value: 'low < lowest(low, 20)[1] and close > lowest(low, 20)[1]' } })
    await wait(300)
    expect(status().dataset.state).toBe('valid')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-code-apply')) })
    expect(screen.getByTestId('create-indicator-code-line').value).toMatch(/lowest\(low, 20\)/)
    expect(status().dataset.state).toBe('valid')
    // one Undo takes the hand edit back
    fireEvent.click(screen.getByTestId('create-indicator-tab-chat'))
    expect(count()).toBe('3')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo')) })
    expect(count()).toBe('7')
  })
  it('the tabs move with the arrow keys', async () => {
    mount()
    await say(STEM)
    fireEvent.keyDown(screen.getByTestId('create-indicator-tab-chat'), { key: 'ArrowRight' })
    expect(screen.getByTestId('create-indicator-tab-code').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getByTestId('create-indicator-tab-code'))
  })
})

describe('the mic (item 2)', () => {
  afterEach(() => { delete window.webkitSpeechRecognition; delete window.SpeechRecognition })
  it('is not rendered where the browser has no speech recognition', () => {
    mount()
    expect(screen.queryByTestId('create-indicator-mic')).toBeNull()
  })
  it('where it has one: a labelled toggle that types what is said into the box, and never sends it', async () => {
    const made = []
    window.webkitSpeechRecognition = class { constructor() { made.push(this); this.start = vi.fn(); this.stop = vi.fn(() => this.onend && this.onend()); this.abort = vi.fn() } }
    const { converse } = mount()
    const mic = screen.getByTestId('create-indicator-mic')
    expect(mic.getAttribute('aria-label')).toBe('Say your idea out loud')
    fireEvent.click(mic)
    expect(made[0].start).toHaveBeenCalled()
    expect(mic.getAttribute('aria-pressed')).toBe('true')
    const res = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal })
    act(() => { made[0].onresult({ results: [res('show me when it gaps up', true)] }) })
    expect(screen.getByTestId('create-indicator-input').value).toBe('show me when it gaps up')
    fireEvent.click(mic)
    expect(made[0].stop).toHaveBeenCalled()
    expect(mic.getAttribute('aria-pressed')).toBe('false')
    expect(converse).not.toHaveBeenCalled()
  })
  it('a blocked microphone says so in one line', () => {
    const made = []
    window.webkitSpeechRecognition = class { constructor() { made.push(this); this.start = vi.fn() } }
    mount()
    fireEvent.click(screen.getByTestId('create-indicator-mic'))
    act(() => { made[0].onerror({ error: 'not-allowed' }) })
    expect(screen.getByTestId('create-indicator-mic-problem').textContent).toMatch(/blocked/)
  })
})

describe('the card: Open in editor on a draft, the versions list, Save as new (items 3, 5)', () => {
  it('an unsaved draft offers Open in editor, which hands over its formula', async () => {
    const onOpenDraftInEditor = vi.fn()
    mount({ onOpenDraftInEditor })
    await say(STEM)
    fireEvent.click(screen.getByTestId('create-indicator-edit-formula'))
    expect(onOpenDraftInEditor).toHaveBeenCalledWith(expect.objectContaining({ source: expect.stringMatching(/lowest\(low, 10\)/) }))
  })
  it('the earlier steps are reachable from the card', async () => {
    mount()
    await say(STEM)
    fireEvent.click(flipChip())
    await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
    await act(async () => {})
    const link = screen.getByTestId('create-indicator-card-versions')
    expect(link.textContent).toMatch(/Earlier steps \(2\)/)
    fireEvent.click(link)
    expect(screen.getAllByTestId('create-indicator-history-step')).toHaveLength(2)
  })
  it('editing a saved indicator: Save as new stores a NEW indicator and leaves the saved one alone', async () => {
    const first = mount()
    await say(STEM)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-save-only')) })
    const saved = store.calls.at(-1)
    first.unmount()
    registry.clearUserDefinitions()
    const editRow = { def_id: 'u_aaaaaaaaaaaa', version: 2, definition: { ...saved.doc, id: 'u_aaaaaaaaaaaa', version: 2 } }
    const { onClose } = mount({ editRow })
    expect(screen.getByTestId('create-indicator-save-as-new').disabled).toBe(false)
    expect(screen.getByTestId('create-indicator-card-versions').textContent).toMatch(/Versions \(2\)/)
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-save-as-new')) })
    const call = store.calls.at(-1)
    expect(call.defId).not.toBe('u_aaaaaaaaaaaa')
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ receipt: expect.anything() }))
  })
})

describe('the split and the phone sheet (items 4, 7)', () => {
  const hostWith = (mode) => {
    const host = document.createElement('div')
    host.setAttribute('data-studio-dock', mode)
    document.body.appendChild(host)
    return host
  }
  it('docked: a keyboard-reachable separator resizes the conversation and the width is remembered per member', async () => {
    const host = hostWith('dock')
    const onDocked = vi.fn()
    mount({ dockHost: host, onDocked })
    const sep = screen.getByTestId('create-indicator-splitter')
    expect(sep.getAttribute('role')).toBe('separator')
    expect(sep.tabIndex).toBe(0)
    fireEvent.keyDown(sep, { key: 'ArrowRight' })
    expect(window.localStorage.getItem(splitKey(null))).toBe('384')
    expect(onDocked.mock.calls.at(-1)[1]).toEqual(expect.objectContaining({ column: 384 }))
    cleanup()
    // reopened: the remembered width is the one asked for
    const again = vi.fn()
    mount({ dockHost: hostWith('dock'), onDocked: again })
    expect(again.mock.calls.at(-1)[1]).toEqual(expect.objectContaining({ column: 384 }))
    fireEvent.keyDown(screen.getByTestId('create-indicator-splitter'), { key: 'Home' })
    expect(window.localStorage.getItem(splitKey(null))).toBeNull()
  })
  it('on a phone: a bottom sheet with snap points; the pane never gives more than half to it; a build lowers it to its peek', async () => {
    const host = hostWith('overlay')
    const onDocked = vi.fn()
    mount({ dockHost: host, onDocked })
    expect(screen.queryByTestId('create-indicator-splitter')).toBeNull()
    const grab = screen.getByTestId('create-indicator-sheet-grabber')
    const panel = screen.getByTestId('create-indicator')
    expect(panel.dataset.snap).toBe('half')
    const halfRoom = onDocked.mock.calls.at(-1)[1].sheet
    fireEvent.keyDown(grab, { key: 'ArrowUp' })
    expect(panel.dataset.snap).toBe('full')
    expect(onDocked.mock.calls.at(-1)[1].sheet).toBe(halfRoom)
    fireEvent.keyDown(grab, { key: 'Home' })
    expect(panel.dataset.snap).toBe('peek')
    expect(onDocked.mock.calls.at(-1)[1].sheet).toBeLessThan(halfRoom)
    fireEvent.click(grab)
    expect(panel.dataset.snap).toBe('half')
    await say(STEM)
    expect(panel.dataset.snap).toBe('peek')
    expect(screen.getByTestId('create-indicator-peek').textContent).toMatch(/Undercut and Rally · Happened 7 times/)
    fireEvent.click(screen.getByTestId('create-indicator-peek'))
    expect(panel.dataset.snap).toBe('half')
  })
})

const openWindow = async () => {
  await say(STEM)
  fireEvent.click(screen.getByTestId('create-indicator-settings-toggle'))
  return screen.getByTestId('studio-settings-window')
}

describe('the settings window, in the generated shape (item 6)', () => {
  it('Inputs grouped by the line they sit in, in plain words; tabs move with the arrow keys', async () => {
    mount()
    await openWindow()
    expect(['inputs', 'style', 'visibility'].map((k) => screen.getByTestId(`studio-settings-tab-${k}`).textContent)).toEqual(['Inputs', 'Style', 'Visibility'])
    const group = screen.getAllByTestId('studio-settings-group')[0]
    expect(group.textContent).toMatch(/^Undercut/)
    expect(group.textContent).not.toMatch(/#\d|\buar\b/)
    fireEvent.keyDown(screen.getByTestId('studio-settings-tab-inputs'), { key: 'ArrowRight' })
    expect(screen.getByTestId('studio-settings-tab-style').getAttribute('aria-selected')).toBe('true')
  })
  it('Style: one row per output; Show it and Colour are one Undo step each', async () => {
    mount()
    await openWindow()
    fireEvent.click(screen.getByTestId('studio-settings-tab-style'))
    expect(screen.getAllByTestId('studio-settings-style-row')).toHaveLength(1)
    await act(async () => { fireEvent.change(screen.getByTestId('studio-settings-color'), { target: { value: '#ff8800' } }) })
    expect(screen.getByTestId('studio-settings-color').value).toBe('#ff8800')
    expect(screen.getByTestId('studio-settings-visible').getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByTestId('studio-settings-visible')) })
    expect(screen.getByTestId('studio-settings-visible').getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByTestId('studio-settings-done'))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo')) })
    fireEvent.click(screen.getByTestId('create-indicator-settings-toggle'))
    fireEvent.click(screen.getByTestId('studio-settings-tab-style'))
    expect(screen.getByTestId('studio-settings-visible').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('studio-settings-color').value).toBe('#ff8800')
  })
  it('Defaults: save as my defaults, reset to how it was built, load my defaults', async () => {
    mount()
    await openWindow()
    fireEvent.click(screen.getByTestId('studio-settings-tab-style'))
    const built = screen.getByTestId('studio-settings-color').value
    await act(async () => { fireEvent.change(screen.getByTestId('studio-settings-color'), { target: { value: '#123456' } }) })
    const item = (name) => {
      fireEvent.click(screen.getByTestId('studio-settings-defaults'))
      return within(screen.getByTestId('studio-settings-defaults-menu')).getByRole('menuitem', { name })
    }
    { const el = item('Save as my defaults'); await act(async () => { fireEvent.click(el) }) }
    expect(JSON.parse(window.localStorage.getItem('uct.createIndicator.lookDefaults:anon')).looks[0].color).toBe('#123456')
    { const el = item('Reset to how it was built'); await act(async () => { fireEvent.click(el) }) }
    expect(screen.getByTestId('studio-settings-color').value).toBe(built)
    { const el = item('Load my defaults'); await act(async () => { fireEvent.click(el) }) }
    expect(screen.getByTestId('studio-settings-color').value).toBe('#123456')
  })
  it('Visibility per timeframe rides on the chart copy when it is added', async () => {
    const { onChange } = mount()
    await openWindow()
    fireEvent.click(screen.getByTestId('studio-settings-tab-visibility'))
    fireEvent.click(screen.getByTestId('studio-settings-vis-custom'))
    expect(screen.getByTestId('studio-settings-tfs')).toBeTruthy()
    fireEvent.click(screen.getByTestId('studio-settings-vis-intraday'))
    expect(screen.getByTestId('studio-settings-vis-summary').textContent).toMatch(/^Intraday only/)
    fireEvent.click(screen.getByTestId('studio-settings-done'))
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-card-save')) })
    const next = onChange.mock.calls.at(-1)[0]
    const added = next.indicatorInstances.find((i) => /^u_/.test(i.defId))
    expect(added.visibility).toEqual({ preset: 'intraday' })
  })
})

describe('Design A2: a "how I read your ask" chip', () => {
  it('a press applies the sibling reading with no model call, and Undo takes it back (mutant: send it through flipTo)', async () => {
    const { converse } = mount()
    await say(STEM)
    const calls = converse.mock.calls.length
    const chip = () => screen.getAllByTestId('create-indicator-reading').find((c) => c.dataset.reading === 'window_inclusive')
    expect(chip().textContent).toBe('window = the 10 bars before today')
    // phone walk 2026-12-06: the readings are their own line of the strip, never the tail of the rule's sideways row
    // (mutant: render them inside the chips row again)
    expect(screen.getByTestId('create-indicator-readings').parentElement).toBe(screen.getByTestId('create-indicator-rule'))
    fireEvent.click(chip())
    const options = screen.getAllByTestId('create-indicator-flip-option')
    expect(options[1].textContent).toContain('the last 10 bars including today')
    // A3: each counted reading draws its own marks as a sparkline (mutant: countFires drops its values)
    expect(screen.getAllByTestId('create-indicator-reading-spark').length).toBeGreaterThanOrEqual(2)
    // A3: no remembered question backs this reading, so no memory toggle is offered (never a false control)
    expect(screen.queryByTestId('create-indicator-reading-remember')).toBeNull()
    await act(async () => { fireEvent.click(options[1]) })
    await act(async () => {})
    expect(converse.mock.calls.length).toBe(calls)
    expect(chip().textContent).toBe('window = the last 10 bars including today')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-strip-undo')) })
    expect(chip().textContent).toBe('window = the 10 bars before today')
    expect(screen.getByTestId('create-indicator-readback')).toBeTruthy()
  })
})
