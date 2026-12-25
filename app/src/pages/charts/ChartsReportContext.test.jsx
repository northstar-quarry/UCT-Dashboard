// What the Charts board adds to a report (Release 2 spec E3): the board's name, and the symbol, timeframe and
// indicators of the chart the member is on. Read once, when the report panel asks; never copied or kept.
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readProvidedContext } from '../../components/feedbackDoor'
import { WorkspaceContext } from './WorkspaceContext'
import ChartsReportContext from './ChartsReportContext'

const SETTINGS = {
  overlays: [
    { type: 'EMA', period: 9, enabled: true },
    { type: 'SMA', period: 50, enabled: false },
    { type: 'SMA', period: 200 },
  ],
  volume: { visible: true },
  // a formula of the member's own: its name is theirs and never leaves the page
  indicatorInstances: [{ id: 'inst:user:1', defId: 'user:abc', name: 'My secret edge', label: 'My secret edge', enabled: true }],
}
const boardChart = (symbol, tf, settings = SETTINGS) => ({ getCaptureState: vi.fn(() => ({ symbol, tf, settings })) })
const workspace = (charts, active = null) => ({ chartApiById: { current: new Map(charts) }, activeChartRef: { current: active } })

const mount = (ws, props = {}) => render(
  <WorkspaceContext.Provider value={ws}>
    <ChartsReportContext board="Swing board" {...props} />
  </WorkspaceContext.Provider>,
)

afterEach(() => { vi.restoreAllMocks() })

describe('ChartsReportContext', () => {
  it('renders nothing', () => {
    const { container, unmount } = mount(workspace([['c1', boardChart('NVDA', 'D')]]))
    expect(container.innerHTML).toBe('')
    unmount()
  })

  it("gives the board's name and the active chart's symbol, timeframe and turned-on indicators", () => {
    const { unmount } = mount(workspace([['c1', boardChart('AAPL', '60')], ['c2', boardChart('NVDA', 'D')]], 'c2'))
    expect(readProvidedContext()).toEqual({ board: 'Swing board', symbol: 'NVDA', timeframe: 'D', indicators: ['EMA 9', 'SMA 200', 'Volume'] })
    unmount()
  })

  it('with no active chart, it is the first chart on the board', () => {
    const { unmount } = mount(workspace([['c1', boardChart('AAPL', '60')], ['c2', boardChart('NVDA', 'D')]]))
    expect(readProvidedContext()).toMatchObject({ symbol: 'AAPL', timeframe: '60' })
    unmount()
  })

  it('an active id that is no longer on the board falls back to the first chart', () => {
    const { unmount } = mount(workspace([['c1', boardChart('AAPL', '60')]], 'gone'))
    expect(readProvidedContext()).toMatchObject({ symbol: 'AAPL' })
    unmount()
  })

  it('⛔ a turned-off indicator is left out, and a hidden volume pane too', () => {
    const settings = { overlays: [{ type: 'EMA', period: 21, enabled: false }, { type: 'SMA', period: 10, enabled: true }], volume: { visible: false } }
    const { unmount } = mount(workspace([['c1', boardChart('NVDA', 'D', settings)]]))
    expect(readProvidedContext().indicators).toEqual(['SMA 10'])
    unmount()
  })

  it('with nothing turned on there is no indicators key at all', () => {
    const settings = { overlays: [{ type: 'EMA', period: 21, enabled: false }], volume: { visible: false } }
    const { unmount } = mount(workspace([['c1', boardChart('NVDA', 'D', settings)]]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board', symbol: 'NVDA', timeframe: 'D' })
    unmount()
  })

  it("⛔ only generated names: a formula the member wrote, and its name, never reach the report", () => {
    const { unmount } = mount(workspace([['c1', boardChart('NVDA', 'D')]]))
    const said = JSON.stringify(readProvidedContext())
    expect(said).not.toMatch(/secret/i)
    expect(said).not.toMatch(/user:abc/)
    for (const name of readProvidedContext().indicators) expect(name).toMatch(/^(EMA|SMA|WMA|VWMA|HMA) \d+$|^Volume$/)
    unmount()
  })

  it('a grid cell answers through agent.read (symbol, tf, cs)', () => {
    const cell = { agent: { read: vi.fn(() => ({ symbol: 'TSLA', tf: '5', cs: { overlays: [{ type: 'EMA', period: 9 }], volume: { visible: false } } })) } }
    const { unmount } = mount(workspace([['g1', cell]]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board', symbol: 'TSLA', timeframe: '5', indicators: ['EMA 9'] })
    unmount()
  })

  it('nothing is read until a report asks, and then once per ask', () => {
    const chart = boardChart('NVDA', 'D')
    const { rerender, unmount } = mount(workspace([['c1', chart]]))
    rerender(
      <WorkspaceContext.Provider value={workspace([['c1', chart]])}>
        <ChartsReportContext board="Swing board" />
      </WorkspaceContext.Provider>,
    )
    expect(chart.getCaptureState).not.toHaveBeenCalled()
    readProvidedContext()
    expect(chart.getCaptureState).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('reads the board as it is NOW: a renamed board and a new chart, with no second registration', () => {
    const first = workspace([['c1', boardChart('NVDA', 'D')]])
    const { rerender, unmount } = mount(first)
    rerender(
      <WorkspaceContext.Provider value={workspace([['c9', boardChart('AMD', 'W')]])}>
        <ChartsReportContext board="Earnings week" />
      </WorkspaceContext.Provider>,
    )
    expect(readProvidedContext()).toMatchObject({ board: 'Earnings week', symbol: 'AMD', timeframe: 'W' })
    unmount()
  })

  it('a board with no chart gives its name alone, and an unnamed board gives no board key', () => {
    const a = mount(workspace([]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board' })
    a.unmount()
    const b = mount(workspace([['c1', boardChart('NVDA', 'D', null)]]), { board: '' })
    expect(readProvidedContext()).toEqual({ symbol: 'NVDA', timeframe: 'D' })
    b.unmount()
  })

  it('a chart that throws, or answers nothing, costs the report only its part', () => {
    const broken = { getCaptureState: () => { throw new Error('chart is mid-teardown') } }
    const a = mount(workspace([['c1', broken]]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board' })
    a.unmount()
    const silent = { getCaptureState: () => null, agent: { read: () => null } }
    const b = mount(workspace([['c1', silent]]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board' })
    b.unmount()
    // values of the wrong type are dropped, not sent
    const odd = { getCaptureState: () => ({ symbol: 42, tf: null, settings: { overlays: 'nope' } }) }
    const c = mount(workspace([['c1', odd]]))
    expect(readProvidedContext()).toEqual({ board: 'Swing board', indicators: ['Volume'] })
    c.unmount()
  })

  it('outside a workspace (no context) it still gives the board name and never throws', () => {
    const { unmount } = render(<ChartsReportContext board="Swing board" />)
    expect(readProvidedContext()).toEqual({ board: 'Swing board' })
    unmount()
  })

  it('⛔ a hidden board says nothing, and so does one that has left the screen', () => {
    const ws = workspace([['c1', boardChart('NVDA', 'D')]])
    const view = (active) => (
      <WorkspaceContext.Provider value={ws}>
        <ChartsReportContext active={active} board="Swing board" />
      </WorkspaceContext.Provider>
    )
    const { rerender, unmount } = render(view(false))
    expect(readProvidedContext()).toEqual({})
    rerender(view(true))
    expect(readProvidedContext()).toMatchObject({ symbol: 'NVDA' })
    rerender(view(false))
    expect(readProvidedContext()).toEqual({})
    rerender(view(true))
    unmount()
    expect(readProvidedContext()).toEqual({})
  })
})
