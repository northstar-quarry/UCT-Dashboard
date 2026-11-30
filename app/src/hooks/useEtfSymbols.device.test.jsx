// (2026-11-30, zero shifts) the ETF list is remembered on the device (hooks/useEtfSymbols.js ETF_SYMBOLS_STORE_NAME):
//   E1 a repeat profile knows a fund at the FIRST render, before any answer
//   E2 the page still asks once and adopts (and stores) the server's list
//   E3 a failed or empty answer never wipes the remembered list
import { renderHook, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import useEtfSymbols, { ETF_SYMBOLS_STORE_NAME, __resetEtfSymbolsForTests } from './useEtfSymbols'

let fetchMock
beforeEach(() => { localStorage.clear(); fetchMock = vi.fn(); globalThis.fetch = fetchMock })
afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('the ETF list on the device', () => {
  it('E1 a remembered list answers at the first render (a fresh page: the module loads after the device has it)', async () => {
    localStorage.setItem(ETF_SYMBOLS_STORE_NAME, JSON.stringify(['SPY', 'QQQ']))
    fetchMock.mockReturnValue(new Promise(() => {}))   // the answer never comes
    vi.resetModules()
    const fresh = (await import('./useEtfSymbols')).default
    const { result } = renderHook(() => fresh())
    expect(result.current.ready).toBe(true)
    expect(result.current.isEtf('spy')).toBe(true)
    expect(result.current.isEtf('AAPL')).toBe(false)
  })
  it('E2 the server\'s list is adopted and stored', async () => {
    localStorage.setItem(ETF_SYMBOLS_STORE_NAME, JSON.stringify(['SPY']))
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ symbols: ['SPY', 'IWM'] }) })
    __resetEtfSymbolsForTests()
    const { result } = renderHook(() => useEtfSymbols())
    await waitFor(() => expect(result.current.isEtf('IWM')).toBe(true))
    expect(JSON.parse(localStorage.getItem(ETF_SYMBOLS_STORE_NAME))).toEqual(['SPY', 'IWM'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('E3 a failed or empty answer keeps the remembered list', async () => {
    for (const answer of [() => Promise.reject(new Error('down')), () => Promise.resolve({ ok: true, json: async () => ({ symbols: [] }) })]) {
      localStorage.setItem(ETF_SYMBOLS_STORE_NAME, JSON.stringify(['SPY']))
      fetchMock.mockImplementation(answer)
      __resetEtfSymbolsForTests()
      const { result } = renderHook(() => useEtfSymbols())
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      await new Promise((r) => setTimeout(r, 0))
      expect(result.current.isEtf('SPY')).toBe(true)
      expect(JSON.parse(localStorage.getItem(ETF_SYMBOLS_STORE_NAME))).toEqual(['SPY'])
      fetchMock.mockReset()
    }
  })
})
