// (2026-12-30) The example programs under the Code tab's editor: opened by a press, never over work not applied.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import ScriptCodeView from './ScriptCodeView'
import ScriptExamples from './ScriptExamples'
import { EXAMPLE_SCRIPTS } from '../editor/exampleScripts'

afterEach(cleanup)
const ROWS = [{ id: 'a', name: 'First', shows: 'One.', source: 'indicator(A)' }, { id: 'b', name: 'Second', shows: 'Two.', source: 'indicator(B)' }]
const open = async () => {
  const list = screen.getByTestId('create-indicator-js-examples')
  list.open = true
  fireEvent(list, new Event('toggle'))
  await waitFor(() => expect(screen.getAllByTestId('create-indicator-js-example').length).toBeGreaterThan(0))
}
const row = (name) => screen.getAllByTestId('create-indicator-js-example').find((b) => b.dataset.name === name)

describe('the list', () => {
  it('SE1 is read when it is first opened, once, and never with the tab', async () => {
    const load = vi.fn(async () => ROWS)
    render(<ScriptExamples onOpen={() => {}} load={load} />)
    expect(load).not.toHaveBeenCalled()
    await open()
    await open()
    expect(load).toHaveBeenCalledTimes(1)
    expect(screen.getByText('One.')).toBeTruthy()
  })
  it('SE2 pressing one hands over its program', async () => {
    const onOpen = vi.fn()
    render(<ScriptExamples onOpen={onOpen} load={async () => ROWS} />)
    await open()
    fireEvent.click(row('b'))
    expect(onOpen).toHaveBeenCalledWith('indicator(B)', ROWS[1])
  })
  it('SE3 over work not applied it asks first; "Keep mine" keeps it', async () => {
    const onOpen = vi.fn()
    render(<ScriptExamples edited onOpen={onOpen} load={async () => ROWS} />)
    await open()
    fireEvent.click(row('a'))
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('create-indicator-js-example-keep'))
    expect(screen.queryByTestId('create-indicator-js-example-ask')).toBeNull()
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(row('a'))
    fireEvent.click(screen.getByTestId('create-indicator-js-example-replace'))
    expect(onOpen).toHaveBeenCalledWith('indicator(A)', ROWS[0])
  })
  it('SE4 a list that could not be read says so, and is asked for again', async () => {
    // (2026-12-30) offline until this test says otherwise: opening it sends the browser's own toggle too, and a second ask
    // that worked took the sentence away before it could be seen
    let offline = true
    const load = vi.fn(() => (offline ? Promise.reject(new Error('offline')) : Promise.resolve(ROWS)))
    render(<ScriptExamples onOpen={() => {}} load={load} />)
    const list = screen.getByTestId('create-indicator-js-examples')
    list.open = true
    fireEvent(list, new Event('toggle'))
    await screen.findByText(/could not be loaded/)
    offline = false
    await open()
    expect(screen.queryByText(/could not be loaded/)).toBeNull()
  })
})

describe('by way of trading', () => {
  it('SE4b each group is named once, the kinds of display first, and one for another chart says which', async () => {
    const rows = [...ROWS, { id: 'c', group: 'Day trading', needs: 'intraday', name: 'Third', shows: 'Three.', source: 'indicator(C)' },
      { id: 'd', group: 'Risk', name: 'Fourth', shows: 'Four.', source: 'indicator(D)' }, { ...ROWS[0], id: 'e', group: 'Day trading' }]
    render(<ScriptExamples onOpen={() => {}} load={async () => rows} />)
    await open()
    const groups = screen.getAllByTestId('create-indicator-js-example-group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Kinds of display', 'Day trading', 'Risk'])
    expect(groups[1].querySelectorAll('button')).toHaveLength(2)
    expect(screen.getByText('Three. For an intraday chart.')).toBeTruthy()
    expect(screen.getByText('Four.')).toBeTruthy()
  })
})

describe('in the Code tab', () => {
  it('SE5 the example becomes the draft, as an edit still to apply', async () => {
    const onDraft = vi.fn()
    render(<ScriptCodeView source="indicator(X)" check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={onDraft}
      loadEditor={async () => null} />)
    await open()
    fireEvent.click(row('heatmap'))
    expect(onDraft).toHaveBeenLastCalledWith(EXAMPLE_SCRIPTS.find((x) => x.id === 'heatmap').source)
  })
  it('SE6 with a draft standing, the draft is asked about', async () => {
    const onDraft = vi.fn()
    render(<ScriptCodeView source="indicator(X)" draft="indicator(MINE)" check={async () => ({ ok: true })} apply={async () => ({ ok: true })} onDraft={onDraft}
      loadEditor={async () => null} />)
    await open()
    fireEvent.click(row('heatmap'))
    expect(onDraft).not.toHaveBeenCalled()
    expect(screen.getByTestId('create-indicator-js-example-ask')).toBeTruthy()
  })
})
