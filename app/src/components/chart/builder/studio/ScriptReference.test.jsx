// app/src/components/chart/builder/studio/ScriptReference.test.jsx
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import ScriptReference, { REFERENCE_PAGE } from './ScriptReference'
import ScriptCodeView from './ScriptCodeView'
import { referenceGroups } from '../editor/jsReference'

afterEach(() => { cleanup() })
const groupsShown = () => screen.getAllByTestId('create-indicator-js-reference-group')
const rowsIn = (el) => [...el.querySelectorAll('[data-testid="create-indicator-js-reference-insert"]')]

describe('the reference', () => {
  it('lists every group, each a page long until asked for all of it', () => {
    render(<ScriptReference onInsert={() => {}} />)
    const all = referenceGroups()
    expect(groupsShown().map((g) => g.getAttribute('data-group'))).toEqual(all.map((g) => g.key))
    const ta = groupsShown().find((g) => g.getAttribute('data-group') === 'ta')
    expect(rowsIn(ta)).toHaveLength(REFERENCE_PAGE)
    fireEvent.click(ta.querySelector('[data-testid="create-indicator-js-reference-more"]'))
    expect(rowsIn(ta)).toHaveLength(all.find((g) => g.key === 'ta').rows.length)
  })
  it('a search shows only what matches, opened, with no page cut', () => {
    render(<ScriptReference onInsert={() => {}} />)
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: 'rsi' } })
    const shown = groupsShown()
    expect(shown.every((g) => g.open)).toBe(true)
    const names = shown.flatMap((g) => rowsIn(g).map((b) => b.getAttribute('data-name')))
    expect(names).toContain('rsi')
    expect(names).not.toContain('sma')
  })
  it('a search with no match says so and points at Chat', () => {
    render(<ScriptReference onInsert={() => {}} />)
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: 'zzzzqqqq' } })
    expect(screen.queryAllByTestId('create-indicator-js-reference-group')).toHaveLength(0)
    expect(screen.getByTestId('create-indicator-js-reference-none').textContent).toContain('zzzzqqqq')
  })
  it('pressing a row hands its text to the caller', () => {
    const onInsert = vi.fn()
    render(<ScriptReference onInsert={onInsert} />)
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: 'bar.ta.sma' } })
    fireEvent.click(screen.getAllByTestId('create-indicator-js-reference-insert').find((b) => b.getAttribute('data-name') === 'sma'))
    expect(onInsert).toHaveBeenCalledWith('bar.ta.sma(src, len)', expect.objectContaining({ name: 'sma' }))
  })
})

describe('in the Code tab', () => {
  const SOURCE = 'const a = 1\nconst b = 2'
  function mount() {
    const onDraft = vi.fn()
    render(<ScriptCodeView source={SOURCE} check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={onDraft}
      loadEditor={() => Promise.resolve(null)} />)
    return { onDraft, box: screen.getByTestId('create-indicator-js-code') }
  }
  const press = (name) => {
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: name } })
    fireEvent.click(screen.getAllByTestId('create-indicator-js-reference-insert').find((b) => b.getAttribute('data-name') === name))
  }
  it('a row goes into the program AT THE CURSOR, and the program becomes the draft', () => {
    const { onDraft, box } = mount()
    box.setSelectionRange(10, 10)                       // just before the "1"
    press('close')
    expect(onDraft).toHaveBeenLastCalledWith('const a = bar.close1\nconst b = 2')
  })
  it('a UCT data read is put at the cursor AND listed in the program’s data: [ ]', () => {
    const onDraft = vi.fn()
    const src = "indicator({ data: [], compute(bar) { return { v:  } } })"
    render(<ScriptCodeView source={src} check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={onDraft}
      loadEditor={() => Promise.resolve(null)} />)
    const box = screen.getByTestId('create-indicator-js-code')
    const at = src.indexOf('v:  ') + 3
    box.setSelectionRange(at, at)
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: 'EV-FRR-D0' } })
    fireEvent.click(screen.getAllByTestId('create-indicator-js-reference-insert').find((b) => b.getAttribute('data-name') === 'EV-FRR-D0'))
    expect(onDraft).toHaveBeenLastCalledWith("indicator({ data: ['EV-FRR-D0'], compute(bar) { return { v: bar.data('EV-FRR-D0') } } })")
  })
  it('and in the real editor too: one change puts it at the cursor and lists it, with the cursor after what was put', async () => {
    const src = "indicator({ data: ['A.B'], compute(bar) { return { v:  } } })"
    let draft = null
    render(<ScriptCodeView source={src} check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={(d) => { draft = d }}
      loadEditor={() => import('../editor/CodeEditor').then((m) => m.default)} />)
    const host = await screen.findByTestId('create-indicator-js-editor')
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor'))
    const at = src.indexOf('v:  ') + 3
    act(() => { view.dispatch({ selection: { anchor: at } }) })
    fireEvent.change(screen.getByTestId('create-indicator-js-reference-search'), { target: { value: 'EV-FSI-D0' } })
    act(() => { fireEvent.click(screen.getAllByTestId('create-indicator-js-reference-insert').find((b) => b.getAttribute('data-name') === 'EV-FSI-D0')) })
    const want = "indicator({ data: ['A.B', 'EV-FSI-D0'], compute(bar) { return { v: bar.data('EV-FSI-D0') } } })"
    expect(view.state.doc.toString()).toBe(want)
    expect(draft).toBe(want)
    expect(view.state.selection.main.head).toBe(want.indexOf("bar.data('EV-FSI-D0')") + "bar.data('EV-FSI-D0')".length)
  })
  it('a selection is replaced by it', () => {
    const { onDraft, box } = mount()
    box.setSelectionRange(10, 11)                       // the "1"
    press('close')
    expect(onDraft).toHaveBeenLastCalledWith('const a = bar.close\nconst b = 2')
  })
})

// (2026-12-29) the member's own saved indicators, listed when the reference is first opened
describe('your saved indicators in the reference', () => {
  const LIST = [
    { def_id: 'u_a', name: 'Slow average', version: 3, usable: true, why: null },
    { def_id: 'u_c', name: 'RS rating', version: 2, usable: false, why: "RS rating is a script indicator; only a formula's output can be used inside another indicator" },
  ]
  // ⛔ the test DOM fires `toggle` ITSELF when `open` is added or removed, one task later (jsdom,
  // `HTMLDetailsElement`). ⚰️ This helper also fired one by hand, so a first open was two events whose order against the
  // list's answer depended on the machine's load: the list was read twice or three times, at random. An open here is
  // the member's own: closed first if it stands open, then opened, each given its task.
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const open = async () => {
    const box = screen.getByTestId('create-indicator-js-reference')
    await act(async () => {
      if (box.open) { box.open = false; await tick() }
      box.open = true
      await tick()
      await tick()
    })
    return box
  }
  const savedShown = () => groupsShown().find((g) => g.getAttribute('data-group') === 'saved')

  it('are read ONCE when it is first opened, never before, and listed after the functions on bar', async () => {
    const loadSaved = vi.fn(async () => ({ ok: true, indicators: LIST }))
    render(<ScriptReference onInsert={() => {}} loadSaved={loadSaved} />)
    expect(loadSaved).not.toHaveBeenCalled()
    expect(savedShown()).toBeUndefined()
    await open()
    await open()
    expect(loadSaved).toHaveBeenCalledTimes(1)
    const keys = groupsShown().map((g) => g.getAttribute('data-group'))
    expect(keys.indexOf('saved')).toBe(keys.indexOf('calls') + 1)
  })
  it('one that can be used is pressed into the program; one that cannot says why and has no button', async () => {
    const onInsert = vi.fn()
    render(<ScriptReference onInsert={onInsert} loadSaved={async () => ({ ok: true, indicators: LIST })} />)
    await open()
    const g = savedShown()
    expect(rowsIn(g).map((b) => b.getAttribute('data-name'))).toEqual(['Slow average'])
    fireEvent.click(rowsIn(g)[0])
    expect(onInsert).toHaveBeenCalledWith("bar.use('Slow average')", expect.objectContaining({ use: 'Slow average' }))
    const no = g.querySelector('[data-testid="create-indicator-js-reference-unusable"]')
    expect(no.getAttribute('data-name')).toBe('RS rating')
    expect(g.textContent).toContain("only a formula's output can be used inside another indicator")
  })
  it('a list that could not be read shows no group, and is asked for again at the next open', async () => {
    const loadSaved = vi.fn(async () => ({ ok: false }))
    render(<ScriptReference onInsert={() => {}} loadSaved={loadSaved} />)
    await open()
    expect(savedShown()).toBeUndefined()
    loadSaved.mockImplementation(async () => ({ ok: true, indicators: LIST }))
    await open()
    expect(loadSaved).toHaveBeenCalledTimes(2)
    expect(savedShown()).toBeDefined()
  })
  it('⭐ in the Code tab: the read goes in at the cursor AND the name is listed in uses', async () => {
    const onDraft = vi.fn()
    const src = "indicator({\n  name: 'N',\n  compute(bar) { return { v:  } },\n})"
    render(<ScriptCodeView source={src} check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={onDraft}
      loadEditor={() => Promise.resolve(null)} loadSaved={async () => ({ ok: true, indicators: LIST })} />)
    const box = screen.getByTestId('create-indicator-js-code')
    const at = src.indexOf('v:  ') + 3
    box.setSelectionRange(at, at)
    await open()
    fireEvent.click(rowsIn(savedShown())[0])
    expect(onDraft).toHaveBeenLastCalledWith("indicator({\n  uses: ['Slow average'],\n  name: 'N',\n  compute(bar) { return { v: bar.use('Slow average') } },\n})")
  })
})
