import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'

let fail = false
let loads = 0
vi.mock('../lazyDoor', async (real) => {
  const m = await real()
  // the door's own importer, with a load this test can fail
  return { ...m, lazyDoor: (importer) => m.lazyDoor(() => { loads += 1; return fail ? Promise.reject(new Error('offline')) : importer() }) }
})
// the sheet reads the context of the mount under test (each test loads the door's module afresh)
const hub = { use: null }
vi.mock('./TickerHubSheet', () => ({
  default: function Sheet() { const { sym, closeTicker } = hub.use(); return sym ? <button onClick={closeTicker}>{`hub ${sym}`}</button> : null },
}))

async function mount() {
  vi.resetModules()
  const { TickerHubProvider, useTickerHub } = await import('./TickerHubContext')
  hub.use = useTickerHub
  const { default: Door } = await import('./TickerHubDoor')
  function Rows() { const { openTicker, sym } = useTickerHub(); return <><button onClick={() => openTicker('NVDA')}>row</button><i data-testid="sym">{sym || 'none'}</i></> }
  render(<TickerHubProvider><Rows /><Door /></TickerHubProvider>)
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })

describe('the ticker hub loads after first paint', () => {
  beforeEach(() => { fail = false; loads = 0; window.requestIdleCallback = vi.fn(() => 1); window.cancelIdleCallback = vi.fn() })

  it('asks for nothing while the page opens, and for the sheet once the page is idle', async () => {
    await mount()
    expect(loads).toBe(0)
    await act(async () => { window.requestIdleCallback.mock.calls[0][0]() })
    expect(loads).toBe(1)
    expect(screen.queryByText(/^hub/)).toBeNull()
  })

  it('a ticker opened before the sheet has landed opens when it lands, and closes', async () => {
    await mount()
    fireEvent.click(screen.getByText('row'))
    fireEvent.click(await screen.findByText('hub NVDA'))
    expect(screen.queryByText('hub NVDA')).toBeNull()
  })

  it('a failed load closes the hub and never reloads the page; the next press loads again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    fail = true
    await mount()
    fireEvent.click(screen.getByText('row'))
    await settle()
    expect(screen.getByTestId('sym').textContent).toBe('none')
    fail = false
    fireEvent.click(screen.getByText('row'))
    expect(await screen.findByText('hub NVDA')).toBeTruthy()
    quiet.mockRestore()
  })
})
