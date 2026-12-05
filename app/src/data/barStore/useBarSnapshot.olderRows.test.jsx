// ⚡ (2026-12-04, the owner's board) A SHOWN CHART RENDERS "ONLY OLDER ROWS ADDED" AS A TRANSITION.
// After a fresh ticker the shown charts re-rendered synchronously on every step of its deeper history (100-250 ms tasks),
// and a key pressed in the 3-4 s after waited behind them. Such a change moves nothing on screen (the rows are left of the
// render window), so it now renders as an interruptible transition; every other change stays synchronous.
//   O1 the predicate: older rows in front -> yes; a newest-row change, a status change, a different first row, fewer
//      rows, the same array -> no
//   O2 through the hook: an older-rows change is scheduled as a transition and the hook then returns the new snapshot;
//      a newest-row change notifies synchronously (no transition)
//   O3 a hidden layer is not touched (its own feed decides, as before)
// Mutation proof: the hook's wrapper always calling the synchronous callback -> O2 red.
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { useBarSnapshot, olderRowsOnly, olderRowsStats } from './useBarSnapshot'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'

const row = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })
const rows = (from, n) => Array.from({ length: n }, (_, i) => row(from + i * 300))
const snapOf = (bars, extra = {}) => ({ key: 'K', sym: 'SIM', tf: '5', status: 'ok', bars, ...extra })

function fakeStore(initial) {
  let snap = initial
  const subs = new Set()
  return {
    getSnapshot: () => snap,
    getBaseSnapshot: () => snap,
    subscribe: (k, cb) => { subs.add(cb); const off = () => subs.delete(cb); off.retune = () => {}; off.setHidden = () => {}; return off },
    set(next) { snap = next; for (const cb of [...subs]) cb() },
  }
}

describe('olderRowsOnly (O1)', () => {
  const shown = snapOf(rows(10_000, 50))
  it('older rows added in front: yes', () => {
    expect(olderRowsOnly(shown, snapOf([...rows(10_000 - 300 * 20, 20), ...shown.bars]))).toBe(true)
  })
  it('the newest row changed: no', () => {
    const b = [...rows(10_000 - 300 * 20, 20), ...shown.bars.slice(0, -1), row(shown.bars.at(-1).t, 101)]
    expect(olderRowsOnly(shown, snapOf(b))).toBe(false)
  })
  it('another rendered field changed: no', () => {
    expect(olderRowsOnly(shown, snapOf([...rows(10_000 - 300 * 20, 20), ...shown.bars], { status: 'updating' }))).toBe(false)
  })
  it('a newer row appended, fewer rows, the same array, a misaligned first row: no', () => {
    expect(olderRowsOnly(shown, snapOf([...shown.bars, row(shown.bars.at(-1).t + 300)]))).toBe(false)
    expect(olderRowsOnly(shown, snapOf(shown.bars.slice(1)))).toBe(false)
    expect(olderRowsOnly(shown, snapOf(shown.bars))).toBe(false)
    expect(olderRowsOnly(shown, snapOf([...rows(10_000 - 300 * 20, 20), ...shown.bars.slice(1), row(shown.bars.at(-1).t + 300)]))).toBe(false)
  })
})

describe('the shown chart through the hook (O2, O3)', () => {
  it('O2 an older-rows change renders as a transition; a newest-row change stays synchronous', async () => {
    const first = snapOf(rows(10_000, 50))
    const st = fakeStore(first)
    const { result } = renderHook(() => useBarSnapshot('K', { store: st }))
    expect(result.current).toBe(first)
    const t0 = olderRowsStats().transitions
    const deeper = snapOf([...rows(10_000 - 300 * 20, 20), ...first.bars])
    await act(async () => { st.set(deeper) })
    expect(olderRowsStats().transitions - t0, 'scheduled as a transition').toBe(1)
    expect(result.current, 'and rendered: the hook returns the store’s snapshot of now').toBe(deeper)
    const tick = snapOf([...deeper.bars.slice(0, -1), row(deeper.bars.at(-1).t, 105)])
    const t1 = olderRowsStats().transitions
    act(() => { st.set(tick) })
    expect(olderRowsStats().transitions - t1, 'a live change is never deferred').toBe(0)
    expect(result.current).toBe(tick)
  })

  it('O3 a hidden layer is left to its own feed (no older-rows transition)', async () => {
    const first = snapOf(rows(10_000, 50))
    const st = fakeStore(first)
    const board = createBoardVisibility({ layer: true })
    const slot = createBoardVisibility({ layer: true, parent: board })
    slot.set('hidden')
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: slot }, children)
    renderHook(() => useBarSnapshot('K', { store: st }), { wrapper })
    const t0 = olderRowsStats().transitions
    await act(async () => { st.set(snapOf([...rows(10_000 - 300 * 20, 20), ...first.bars])) })
    expect(olderRowsStats().transitions - t0).toBe(0)
  })
})
