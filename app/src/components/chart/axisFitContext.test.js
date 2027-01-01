// ONE PRICE-AXIS WIDTH FOR A GRID, FROM A SHARE THAT LASTS (axisFitContext createKeptAxisShare, 2026-12-30). The charts here are
// stand-ins that measure as the library does: a column is as wide as its own labels need or as the width it was told, whichever
// is more.
//   A1 the column is the widest chart's, whoever reports first
//   A2 a chart that shows another ticker, and is not the widest, tells nobody anything
//   A3 the widest one leaves (another ticker, or gone): everybody is asked afresh, and the column shrinks to what is left
//   A4 a wider ticker widens it, without asking anybody
//   A5 one chart that throws does not keep the others from being told
// ...and STANDING STILL while somebody looks (`still`, 2027-01-01):
//   B1 the widest one leaves: nobody is told anything, and the column keeps its width
//   B2 `settle`: in that one call it narrows to the widest left, and every chart has that width
//   B3 `settle` with nothing to narrow tells nobody, also after a wider ticker took the column over
//   B4 a wider ticker widens it as ever
//   B5 the last chart gone, the next ones start from nothing
//   B6 it settles a second after the page went to the background, if it is still there, and never again once it is let go
import { afterEach, describe, it, expect, vi } from 'vitest'
import { createKeptAxisShare, settleWhenHidden } from './axisFitContext'

function chart(share, labels) {
  const id = {}
  const c = { labels, told: [], again: 0, min: share.get() }
  c.width = () => Math.max(c.labels, c.min)
  c.measure = () => share.report(id, c.width())
  c.off = share.subscribe((w, again) => { c.min = w; c.told.push(w); if (again) c.again += 1; if (again === 'now') c.measure() })
  c.shows = (w) => { c.labels = w; share.changed(id); c.measure() }
  c.gone = () => { c.off(); share.drop(id) }
  return c
}
const boardOf = (share, ...labels) => { const cs = labels.map((w) => chart(share, w)); for (const c of cs) c.measure(); return { share, cs } }
const board = (...labels) => boardOf(createKeptAxisShare(), ...labels)
const stillBoard = (...labels) => boardOf(createKeptAxisShare({ still: true }), ...labels)
const settle = (cs) => { for (const c of cs) c.measure() }
const forget = (cs) => { for (const c of cs) { c.told = []; c.again = 0 } }

describe('a share that lasts', () => {
  it('A1 the widest chart sets the column', () => {
    for (const order of [[40, 64, 52], [64, 40, 52], [52, 40, 64]]) {
      const { share, cs } = board(...order)
      expect(share.get()).toBe(64)
      expect(cs.map((c) => c.width())).toEqual([64, 64, 64])
    }
  })

  it('A2 another ticker on a chart that is not the widest is told to nobody', () => {
    const { cs } = board(64, 40, 52)
    forget(cs)
    cs[1].shows(44)
    settle(cs)
    expect(cs.map((c) => c.told)).toEqual([[], [], []])
    expect(cs[1].width()).toBe(64)
  })

  it.each([['another ticker', (c) => c.shows(40)], ['gone', (c) => c.gone()]])('A3 the widest one leaves (%s): the column shrinks to the widest left', (how, go) => {
    const { share, cs } = board(52, 64, 44)
    forget(cs)
    go(cs[1])
    expect(cs[0].again, 'the others were not asked again').toBe(1)
    settle(how === 'gone' ? [cs[0], cs[2]] : cs)
    expect(share.get()).toBe(52)
    expect([cs[0].width(), cs[2].width()]).toEqual([52, 52])
  })

  it('A4 a wider ticker widens every column and asks nobody again', () => {
    const { share, cs } = board(52, 44, 44)
    forget(cs)
    cs[2].shows(70)
    expect(share.get()).toBe(70)
    expect(cs.map((c) => c.width())).toEqual([70, 70, 70])
    expect(cs.map((c) => c.again)).toEqual([0, 0, 0])
  })

  it('A5 a chart that throws stops nobody', () => {
    const { share, cs } = board(52, 40)
    share.subscribe(() => { throw new Error('torn down') })
    const last = chart(share, 40)
    cs[1].shows(70)
    expect(last.width()).toBe(70)
  })
})

describe('a share that stands still while somebody looks', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const LEAVES = [['another ticker', (c) => c.shows(40)], ['gone', (c) => c.gone()]]

  it.each(LEAVES)('B1 the widest one leaves (%s): nobody is told, the column stays', (how, go) => {
    const { share, cs } = stillBoard(52, 64, 44)
    forget(cs)
    go(cs[1])
    settle([cs[0], cs[2]])
    expect(cs.map((c) => c.told)).toEqual([[], [], []])
    expect([share.get(), cs[0].width(), cs[2].width()]).toEqual([64, 64, 64])
  })

  it.each(LEAVES)('B2 settle after the widest one left (%s): the widest left sets the column, in that call', (how, go) => {
    for (const order of [[52, 64, 44], [44, 64, 52]]) {
      const { share, cs } = stillBoard(...order)
      go(cs[1])
      share.settle()
      const on = how === 'gone' ? [cs[0], cs[2]] : cs
      expect([share.get(), ...on.map((c) => c.width())]).toEqual([52, ...on.map(() => 52)])
    }
  })

  it('B3 settle with nothing to narrow tells nobody', () => {
    const { share, cs } = stillBoard(52, 64, 44)
    forget(cs)
    share.settle()
    expect(cs.map((c) => c.told), 'the widest is there').toEqual([[], [], []])
    cs[1].shows(40)
    cs[2].shows(80)
    forget(cs)
    share.settle()
    expect(cs.map((c) => c.told), 'a wider one took it over').toEqual([[], [], []])
    cs[2].shows(40)
    share.settle()
    expect(share.get(), 'and when that one leaves').toBe(52)
    forget(cs)
    share.settle()
    expect(cs.map((c) => c.told), 'once').toEqual([[], [], []])
  })

  it('B4 a wider ticker widens every column and asks nobody again', () => {
    const { cs } = stillBoard(52, 44, 44)
    forget(cs)
    cs[2].shows(70)
    expect(cs.map((c) => [c.width(), c.again])).toEqual([[70, 0], [70, 0], [70, 0]])
  })

  it('B5 every chart gone, whoever goes first: the next ones start from nothing', () => {
    for (const order of [[0, 1, 2], [1, 0, 2], [2, 0, 1]]) {
      const { share, cs } = stillBoard(52, 64, 44)
      for (const i of order) cs[i].gone()
      expect(share.get(), `gone in the order ${order}`).toBe(0)
      const next = chart(share, 48); next.measure()
      forget([next])
      share.settle()
      expect([share.get(), next.told]).toEqual([48, []])
    }
  })

  it('B6 a second in the background settles it; a look back sooner, or the stop, does not', () => {
    vi.useFakeTimers()
    const at = vi.spyOn(document, 'visibilityState', 'get')
    const go = (v) => { at.mockReturnValue(v); document.dispatchEvent(new Event('visibilitychange')) }
    const { share, cs } = stillBoard(52, 64, 44)
    const stop = settleWhenHidden(share)
    cs[1].shows(40)
    go('hidden'); vi.advanceTimersByTime(900); go('visible'); vi.advanceTimersByTime(5000)
    expect(share.get(), 'back within the second').toBe(64)
    go('hidden'); vi.advanceTimersByTime(900)
    expect(share.get()).toBe(64)
    vi.advanceTimersByTime(200)
    expect(share.get(), 'in the background').toBe(52)
    go('visible'); cs[0].shows(40)
    go('hidden'); stop(); vi.advanceTimersByTime(5000)
    go('visible'); go('hidden'); vi.advanceTimersByTime(5000)
    expect(share.get(), 'let go').toBe(52)
    // (a share made anew for each ticker has nothing to settle)
    const other = settleWhenHidden({ get: () => 7 })
    go('visible'); go('hidden')
    expect(() => vi.advanceTimersByTime(5000)).not.toThrow()
    other()
  })
})
