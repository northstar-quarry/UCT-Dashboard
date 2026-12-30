// The colours a trade is drawn in on a price chart (tradeInk.js): the member's own up and down pair, readable on the chart they stand on.
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio } from '../../../lib/theme'
import { DARK_PAIR } from './planColors'
import { exitInk, tradeInk } from './tradeInk'

const root = document.documentElement
const page = (vars) => Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v))
afterEach(() => { root.removeAttribute('style'); delete root.dataset.updown })

describe('a trade on a price chart', () => {
  it('a buy and a win share the up colour, a sell, a loss and the stop the down colour; a flat exit is neither', () => {
    const ink = tradeInk()
    expect([ink.buy, ink.win, ink.best]).toEqual(Array(3).fill(DARK_PAIR['green-red'][0]))
    expect([ink.sell, ink.loss, ink.worst, ink.stop]).toEqual(Array(4).fill(DARK_PAIR['green-red'][1]))
    expect([exitInk('Win', ink), exitInk('Loss', ink), exitInk('Breakeven', ink)]).toEqual([ink.win, ink.loss, ink.flat])
    expect(new Set([ink.win, ink.loss, ink.flat, ink.entry]).size).toBe(4)
  })
  it.each(Object.keys(DARK_PAIR))('follows the pair the member picked: %s', (pair) => {
    root.dataset.updown = pair
    const ink = tradeInk('#17181a')
    expect([ink.win, ink.loss]).toEqual(DARK_PAIR[pair])
  })
  it('on a dark chart in a light page it takes the dark themes\' colours, never the page\'s dark ones', () => {
    page({ '--bg': '#ffffff', '--gain': '#1c7a45', '--loss': '#b12f2f', '--ut-gold': '#7a5c16', '--text-muted': '#57606a' })
    const ink = tradeInk('#17181a')
    expect([ink.win, ink.loss]).toEqual(DARK_PAIR['green-red'])
    for (const c of Object.values(ink)) expect(contrastRatio(c, '#17181a')).toBeGreaterThanOrEqual(3)
  })
  it('on a white chart in a dark page every mark can still be seen', () => {
    page({ '--bg': '#000000' })
    for (const [what, c] of Object.entries(tradeInk('#ffffff'))) expect(contrastRatio(c, '#ffffff'), what).toBeGreaterThanOrEqual(3)
  })
})
