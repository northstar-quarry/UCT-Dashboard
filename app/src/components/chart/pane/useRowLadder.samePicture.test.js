// (2026-12-29, #6710 and #6772 on one tree) THE HEADER'S FIT AND THE WAITING UPDATE, AT ONE SHOW. Two parts of a chart follow
// the show of its layer: the header, fitted early while hidden, asks whether its row is still the one it read (useRowLadder
// `rowMoved`) and fits it before the paint; the chart's waiting update runs after the paint when the swap proved the picture
// (chart/samePicture and the tail swap: boardVisibility forwardWhileCurrent, `showsCurrent` 'tail'). Both REAL here, on one
// real layer handle, told in either order.
//   P1 a proved swap: the fit in the show's own task, the update after the paint, once; a fit still owed is taken there too
//   P2 a refused press shows nothing: neither runs, and the early fit is still checked at the next show
//   P3 shown without the proof (the store moved between the decision and the commit): the update in the show's task, and the
//      header is checked after it
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { __resetOwedFitsForTests, owedFitStats } from './useRowLadder'
import { createBoardVisibility, boardHiddenNow, forwardWhileCurrent, noteBoardInput } from '../boardVisibility'

let log = [], frames = [], need = 0, moved = false, early = true, saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  log = []; frames = []; need = 2; moved = false; early = true
  noteBoardInput(-Infinity)
  __resetOwedFitsForTests()
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
})
afterEach(() => { vi.useRealTimers(); [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved })

const microtasks = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const paint = () => act(async () => { const q = frames; frames = []; for (const f of q) f.cb(0); vi.advanceTimersByTime(1); await microtasks() })

/** A hidden layer aimed at a row that needs level 5, an answer waiting for it. `feedFirst`: which part follows the layer first. */
async function layer(feedFirst) {
  const vis = createBoardVisibility({ layer: true, current: true })
  const follow = () => forwardWhileCurrent(vis, () => log.push('update'))
  let feed = feedFirst ? follow() : null
  const h = renderHook((p) => {
    const [level, setLevel] = useState(0)
    useRowLadder({ on: true, max: 9, level, setLevel, deferMeasure: true, width: 800, isClipped: () => { log.push('fit'); return level < need },
      hiddenNow: () => boardHiddenNow(vis), subscribeVisibility: vis.subscribe, earlyNow: () => early, rowMoved: () => moved, ...p })
    return level
  }, { initialProps: { content: 'AAPL' } })
  if (!feed) feed = follow()
  vis.flip('hidden')
  need = 5
  h.rerender({ content: 'GOOGL' })
  await act(microtasks)
  expect(h.result.current, 'NON-VACUITY: fitted while hidden only when a row aimed it').toBe(early ? 5 : 2)
  log = []
  feed.cb()
  expect(log, 'NON-VACUITY: the update waits').toEqual([])
  return { h, vis }
}
/** as useDoubleBuffer shows a layer */
const show = (vis, proof) => act(async () => {
  vis.showsCurrent = proof
  try { vis.flip('visible') } finally { vis.showsCurrent = false }
  await microtasks()
})

describe.each([['the feed first', true], ['the header first', false]])('one show, two followers (%s)', (_, feedFirst) => {
  it.each([['its row moved while hidden', true], ['its fit still owed', false]])('P1 a proved swap (%s): fitted before the paint, updated after it', async (_n, aimed) => {
    early = aimed
    const { h, vis } = await layer(feedFirst)
    moved = true; if (aimed) need = 6
    await show(vis, 'tail')
    expect(h.result.current, 'the header was not fitted in the show').toBe(aimed ? 6 : 5)
    expect(new Set(log), 'the update ran in the press').toEqual(new Set(['fit']))
    const fits = log.length
    await paint()
    expect(log.slice(fits)).toEqual(['update'])
    await paint()
    expect(log.length, 'updated twice').toBe(fits + 1)
  })

  it('P2 a refused press: neither runs, and the next show still checks the header', async () => {
    const { h, vis } = await layer(feedFirst)
    moved = true; need = 6
    await act(async () => { vis.flip('hidden'); await microtasks() })   // (what a press does to every layer it does not show)
    expect(log).toEqual([])
    expect(h.result.current).toBe(5)
    await show(vis, 'tail')
    expect(owedFitStats().earlyRefit).toBe(1)
    expect(h.result.current).toBe(6)
    expect(log).not.toContain('update')
  })

  it('P3 shown without the proof: updated in the press, the header checked after it', async () => {
    const { h, vis } = await layer(feedFirst)
    moved = true; need = 6
    await show(vis, false)
    expect(log[0]).toBe('update')
    expect(log.filter((x) => x === 'update').length).toBe(1)
    expect(h.result.current).toBe(6)
    const n = log.length
    await paint()
    expect(log.slice(n)).not.toContain('update')
  })
})
