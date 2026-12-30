// app/src/components/chart/DateNote.test.jsx
//
// The note that looks for its own proof (chart/DateNote): a proof that comes after the chart was drawn is still read.
//   N1 proved at once: there in the first render, nothing asked      N2 proved later, with NO render of the parent: said within a look
//   N3 until then the loading line, or nothing where there is none   N4 what the proof needs is asked once, and read as it lands
//   N5 once said it stays; a new key starts a new note               N6 it stops looking: after NOTE_LOOKS looks, and when it is gone
//   N7 another ticker, timeframe or date (a new key): the old note is never judged again, one timer runs, and what the old one asked for
//      says nothing for the new one
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import DateNote, { NOTE_LOOK_MS, NOTE_LOOKS } from './DateNote'

const note = () => document.querySelector('[data-view-date-note]')?.textContent ?? null
const loading = () => document.querySelector('[data-view-date-loading]')?.textContent ?? null
const pass = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('DateNote', () => {
  it('N1 proved at once: the note in the first render, nothing asked and nothing looked for', async () => {
    const ask = vi.fn(async () => {}), proved = vi.fn(() => true)
    render(<DateNote proved={proved} ask={ask} loading="Loading">said</DateNote>)
    expect(note()).toBe('said')
    expect(loading()).toBeNull()
    await pass(1000)
    expect(ask).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('N2, N3 proved later without a render of the parent: the loading line, then the note within one look', async () => {
    let ok = false
    render(<DateNote proved={() => ok} loading="Loading">said</DateNote>)
    expect([note(), loading()]).toEqual([null, 'Loading'])
    await pass(500)
    expect([note(), loading()], 'not said unproved').toEqual([null, 'Loading'])
    ok = true
    await pass(NOTE_LOOK_MS)
    expect([note(), loading()]).toEqual(['said', null])
  })
  it('N3 no loading line given: nothing stands there', () => {
    render(<DateNote proved={() => false}>said</DateNote>)
    expect(document.body.textContent).toBe('')
  })
  it('N4 what the proof needs is asked once, and the note comes as it lands, not a look later', async () => {
    let ok = false, land
    const ask = vi.fn(() => new Promise((r) => { land = () => { ok = true; r() } }))
    const view = render(<DateNote proved={() => ok} ask={ask}>said</DateNote>)
    await pass(0)
    view.rerender(<DateNote proved={() => ok} ask={() => ask()}>said</DateNote>)
    await pass(NOTE_LOOK_MS * 3)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(note()).toBeNull()
    land()
    await pass(0)
    expect(note()).toBe('said')
  })
  it('N4 an ask that fails leaves the note unsaid, and nothing is thrown', async () => {
    render(<DateNote proved={() => false} ask={() => Promise.reject(new Error('offline'))}>said</DateNote>)
    await pass(NOTE_LOOK_MS * 2)
    expect(note()).toBeNull()
  })
  it('N5 once said it stays while the proof is re-read; another key starts over', async () => {
    let ok = true
    const view = render(<DateNote key="a" proved={() => ok}>said</DateNote>)
    ok = false
    view.rerender(<DateNote key="a" proved={() => ok}>said</DateNote>)
    expect(note()).toBe('said')
    view.rerender(<DateNote key="b" proved={() => ok}>said</DateNote>)
    expect(note()).toBeNull()
  })
  it('N7 another date while the first is unproved: the old proof is never asked again', async () => {
    let land
    const first = vi.fn(() => false), second = vi.fn(() => false)
    const view = render(<DateNote key="LWACU|60|2023-06-23" proved={first} ask={() => new Promise((r) => { land = r })}>said</DateNote>)
    await pass(NOTE_LOOK_MS * 3)
    expect(first.mock.calls.length, 'NON-VACUITY: it was looking').toBeGreaterThan(3)
    view.rerender(<DateNote key="LWACU|60|2023-06-30" proved={second}>said</DateNote>)
    const n = first.mock.calls.length
    expect(vi.getTimerCount()).toBe(1)
    first.mockImplementation(() => true)
    land()
    await pass(NOTE_LOOK_MS * 5)
    expect(first.mock.calls.length).toBe(n)
    expect(second.mock.calls.length).toBeGreaterThan(3)
    expect(note()).toBeNull()
  })
  it('N6 it stops looking after NOTE_LOOKS looks, and at once when it is gone', async () => {
    const proved = vi.fn(() => false)
    const view = render(<DateNote proved={proved} loading="Loading">said</DateNote>)
    await pass(NOTE_LOOK_MS * (NOTE_LOOKS + 50))
    expect(vi.getTimerCount()).toBe(0)
    expect(proved.mock.calls.length).toBeLessThanOrEqual(NOTE_LOOKS + 5)
    expect(loading()).toBe('Loading')
    view.unmount()
    const again = render(<DateNote proved={proved}>said</DateNote>)
    expect(vi.getTimerCount(), 'NON-VACUITY: it looks').toBe(1)
    again.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
