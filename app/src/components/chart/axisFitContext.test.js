// ONE PRICE-AXIS WIDTH FOR A GRID, FROM A SHARE THAT LASTS (axisFitContext createKeptAxisShare, 2026-12-30). The charts here are
// stand-ins that measure as the library does: a column is as wide as its own labels need or as the width it was told, whichever
// is more, at the next even number.
//   A1 the column is the widest chart's, whoever reports first
//   A2 a chart that shows another ticker, and is not the widest, tells nobody anything
//   A3 the widest one leaves (another ticker, or gone): everybody is asked afresh, and the column shrinks to what is left
//   A4 a wider ticker widens it, without asking anybody
//   A5 an odd width laid out one pixel wider is no new demand
//   A6 one chart that throws does not keep the others from being told
import { describe, it, expect } from 'vitest'
import { createKeptAxisShare } from './axisFitContext'

const even = (w) => w + (w % 2)
function chart(share, labels) {
  const id = {}
  const c = { labels, told: [], again: 0, min: share.get() }
  c.width = () => even(Math.max(c.labels, c.min))
  c.measure = () => share.report(id, c.width())
  c.off = share.subscribe((w, again) => { c.min = w; c.told.push(w); if (again) c.again += 1 })
  c.shows = (w) => { c.labels = w; share.changed(id); c.measure() }
  c.gone = () => { c.off(); share.drop(id) }
  return c
}
const board = (...labels) => { const share = createKeptAxisShare(); const cs = labels.map((w) => chart(share, w)); for (const c of cs) c.measure(); return { share, cs } }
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

  it('A5 an odd width laid out one pixel wider is no new demand: the chart that asked stays the widest', () => {
    const { share, cs } = board(61, 40)
    expect(cs[1].width(), 'NON-VACUITY: the other column is laid out at the next even width').toBe(62)
    settle(cs)
    forget(cs)
    cs[0].shows(40)
    settle(cs)
    expect(share.get(), 'the chart that only followed was taken for the widest').toBe(40)
  })

  it('A6 a chart that throws stops nobody', () => {
    const { share, cs } = board(52, 40)
    share.subscribe(() => { throw new Error('torn down') })
    const last = chart(share, 40)
    cs[1].shows(70)
    expect(last.width()).toBe(70)
  })
})
