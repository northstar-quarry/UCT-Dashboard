/**
 * A chart told of a pick before its page (components/chart/pickAhead.js, 2026-12-28).
 *   K1 the chart is told at once; the page's own change runs after a frame, once
 *   K2 of two picks inside one frame only the last changes the page
 *   K3 the page moving by itself first (Back, a link, gone): the pick's change never runs, and the chart is on the page's ticker again
 *   K4 a window that runs no frames: the page still follows
 * Mutation proof: `send` called at once -> K1 red; pick's cancel() dropped -> K2 red; arrived's cancel() dropped -> K3 red; the backstop dropped -> K4 red.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createPickAhead, PICK_BACKSTOP_MS } from './pickAhead'

let frames
beforeEach(() => {
  vi.useFakeTimers(); frames = []
  vi.stubGlobal('requestAnimationFrame', fn => frames.push(fn))
  vi.stubGlobal('cancelAnimationFrame', id => { frames[id - 1] = () => {} })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const frame = () => { for (const fn of frames.splice(0)) fn() }
const chart = p => { const saw = []; p.subscribe(() => saw.push(p.get())); return saw }

describe('a pick told to the chart ahead of its page', () => {
  test('K1 the chart at once, the page after the frame', () => {
    const p = createPickAhead(), sent = []
    expect(p.heard(), 'no chart').toBe(false)
    const saw = chart(p)
    expect(p.heard()).toBe(true)
    p.pick('AMD', () => sent.push('AMD'))
    expect([saw, sent]).toEqual([['AMD'], []])
    frame()
    expect(sent, 'not in the frame itself').toEqual([])
    vi.advanceTimersByTime(PICK_BACKSTOP_MS * 2)
    expect([sent, p.get()]).toEqual([['AMD'], 'AMD'])
    p.arrived()
    expect([saw, p.get()]).toEqual([['AMD', null], null])
  })
  test('K2 the last of two picks', () => {
    const p = createPickAhead(), sent = []
    chart(p)
    p.pick('AMD', () => sent.push('AMD')); p.pick('ARM', () => sent.push('ARM'))
    frame(); vi.advanceTimersByTime(PICK_BACKSTOP_MS * 2)
    expect(sent).toEqual(['ARM'])
  })
  test('K3 the page moved first', () => {
    const p = createPickAhead(), sent = []
    const saw = chart(p)
    p.pick('AMD', () => sent.push('AMD'))
    p.arrived()
    frame(); vi.advanceTimersByTime(PICK_BACKSTOP_MS * 2)
    expect([sent, saw, p.get()]).toEqual([[], ['AMD', null], null])
  })
  test('K4 no frames', () => {
    const p = createPickAhead(), sent = []
    chart(p)
    p.pick('AMD', () => sent.push('AMD'))
    vi.advanceTimersByTime(PICK_BACKSTOP_MS)
    expect(sent).toEqual(['AMD'])
  })
})
