// The desktop app's Jump List "Recent tickers" (Lane DK): lib/desktopRecents.js and its two doors in nativeBridge.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_RECENT_CAP, DWELL_MS, forgetDesktopTickers, listDesktopTickers, noteDesktopTicker } from './desktopRecents'
import { forgetAppMember, setQuickActionSymbols } from './nativeBridge'

const shell = (caps = ['recent-symbols', 'badge']) => {
  window.uctDesktop = { bridgeVersion: 1, capabilities: caps, setRecentSymbols: vi.fn(), setBadge: vi.fn() }
  return window.uctDesktop
}

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); forgetDesktopTickers() })
afterEach(() => { vi.useRealTimers(); delete window.uctDesktop })

describe('desktopRecents', () => {
  it('counts a ticker once it stayed on screen, newest first, and hands the list to the shell', () => {
    const b = shell()
    noteDesktopTicker('nvda')
    vi.advanceTimersByTime(DWELL_MS - 1)
    expect(b.setRecentSymbols).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith(['NVDA'])
    noteDesktopTicker('AMD')
    vi.advanceTimersByTime(DWELL_MS)
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith(['AMD', 'NVDA'])
    expect(listDesktopTickers()).toEqual(['AMD', 'NVDA'])
  })
  it('skips the symbols flicked past, repeats of the same one, and anything not a ticker', () => {
    const b = shell()
    for (const s of ['AAPL', 'MSFT', 'TSLA']) { noteDesktopTicker(s); vi.advanceTimersByTime(200) }
    noteDesktopTicker('TSLA') // the same pending symbol again (a title rewrite) does not restart the wait
    vi.advanceTimersByTime(DWELL_MS - 200) // 200 ms of TSLA's wait were already over
    expect(b.setRecentSymbols).toHaveBeenCalledTimes(1)
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith(['TSLA'])
    for (const s of ['SPY/QQQ', '$IDX:SEMIS', 'ECON:USCPI', '', null, '1ABC']) { noteDesktopTicker(s); vi.advanceTimersByTime(DWELL_MS) }
    noteDesktopTicker('TSLA') // already first
    vi.advanceTimersByTime(DWELL_MS)
    expect(b.setRecentSymbols).toHaveBeenCalledTimes(1)
  })
  it('keeps at most six', () => {
    const b = shell()
    for (const s of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) { noteDesktopTicker(s); vi.advanceTimersByTime(DWELL_MS) }
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith(['G', 'F', 'E', 'D', 'C', 'B'])
    expect(listDesktopTickers()).toHaveLength(DESKTOP_RECENT_CAP)
  })
  it('does nothing in a browser or an older desktop shell', () => {
    noteDesktopTicker('NVDA')
    vi.advanceTimersByTime(DWELL_MS)
    expect(listDesktopTickers()).toEqual([])
    const old = shell(['badge'])
    noteDesktopTicker('NVDA')
    vi.advanceTimersByTime(DWELL_MS)
    expect(old.setRecentSymbols).not.toHaveBeenCalled()
    expect(listDesktopTickers()).toEqual([])
  })
  it('sign-out forgets the list here and in the shell, and a pending ticker never lands', () => {
    const b = shell()
    noteDesktopTicker('NVDA')
    vi.advanceTimersByTime(DWELL_MS)
    noteDesktopTicker('AMD')
    forgetAppMember()
    vi.advanceTimersByTime(DWELL_MS)
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith([])
    expect(listDesktopTickers()).toEqual([])
  })
  it('setQuickActionSymbols reaches the desktop shell (the phone chart\'s call too)', () => {
    const b = shell()
    setQuickActionSymbols(['NVDA', 'AMD'])
    expect(b.setRecentSymbols).toHaveBeenLastCalledWith(['NVDA', 'AMD'])
  })
})
