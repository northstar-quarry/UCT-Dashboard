// The LIST a showList request asks for is not a NAME for the Watchlist widget that already shows it (probe 2, 2026-12-07, TW3).
// "show Flagged in the other one", with the left widget already on Flagged and the plan aimed at the right one: the requested
// list name "Flagged" was read as naming the LEFT widget (whichWidget callNames: watchName), the op was re-aimed there and ran as a
// no-op ("It already shows Flagged") — the request was not done. Rule: for watchlist.showList the requested list name never names
// a widget; the widget is decided by the other words (position, another list it shows, its linked ticker) or the member is asked.
// Twins: a list name the request does NOT ask for still names its widget; exportList (the list named IS the widget's) unchanged.
// LOCAL, vitest (node), pure functions over a fake host. Written before the fix; the first group failed on master 73763502c14.
import { describe, it, expect } from 'vitest'
import { screenWatchlistWidget } from './watchlistTarget'
import { whichWidget, listSwitchable } from './whichWidget'

const wl = (id, x, name) => ({ id, type: 'watchlist', x, y: 0, w: 4, h: 20, color: 'N', opts: { watchKey: `k:${name}`, watchName: name, watchTab: 'mine' } })
const host = (widgets) => ({ widgets: { snapshot: () => ({ raw: widgets }) } })
const BOARD = host([{ id: 'c', type: 'chart', x: 0, y: 0, w: 16, h: 20, color: 'N', opts: {} }, wl('L', 16, 'Flagged'), wl('R', 20, 'Momentum')])
const show = (widget, source, name) => ({ action: 'watchlist.showList', target: 'board', args: { widget, source, name } })
const how = { type: 'watchlist', can: listSwitchable }

describe('the requested list never names the widget already showing it', () => {
  it('"show Flagged in the other one" (plan: right): never re-aimed onto the left widget that already shows Flagged — asked', () => {
    const out = screenWatchlistWidget({ host: BOARD, ops: [show('R', 'flagged', null)], text: 'show Flagged in the other one' })
    expect(out?.ops?.[0]?.args?.widget, 'never the widget already showing the requested list').not.toBe('L')
    expect(out?.ask, '"the other one" names no widget: asked').toBeTruthy()
  })
  it('"show Flagged in the other one" (plan: left): the plan pick is not kept on a name match either — asked', () => {
    const out = screenWatchlistWidget({ host: BOARD, ops: [show('L', 'flagged', null)], text: 'show Flagged in the other one' })
    expect(out?.ask).toBeTruthy()
  })
  it('the execute-path resolver (resolveArgs → whichWidget) reads it the same way', () => {
    const r = whichWidget({ widget: 'R', source: 'flagged', name: null }, BOARD, 'show Flagged in the other one', { ...how, requested: 'Flagged' })
    expect(r?.args?.widget).not.toBe('L')
    expect(r?.ask).toBeTruthy()
  })
  it('a mine/prebuilt list name asked for ("show Momentum on the other watchlist") never names the right widget showing it', () => {
    const out = screenWatchlistWidget({ host: BOARD, ops: [show('L', 'mine', 'Momentum')], text: 'show Momentum on the other watchlist' })
    expect(out?.ops?.[0]?.args?.widget).not.toBe('R')
    expect(out?.ask).toBeTruthy()
  })
  // red on master too: the requested name made a SECOND name, so a plain position was asked about
  it('a position still names the widget: "show Flagged in the right watchlist" → right', () => {
    expect(screenWatchlistWidget({ host: BOARD, ops: [show('L', 'flagged', null)], text: 'show Flagged in the right watchlist' })?.ops?.[0].args.widget).toBe('R')
  })
  it('"show Flagged in the Momentum watchlist": the other list named → that widget', () => {
    expect(screenWatchlistWidget({ host: BOARD, ops: [show('L', 'flagged', null)], text: 'show Flagged in the Momentum watchlist' })?.ops?.[0].args.widget).toBe('R')
  })
})

describe('twins: unchanged (green before and after)', () => {
  it('a list the request does NOT ask for still names its widget: "put the Flagged watchlist back on its picker" → left', () => {
    expect(screenWatchlistWidget({ host: BOARD, ops: [show('R', 'picker', null)], text: 'put the Flagged watchlist back on its picker' })?.ops?.[0].args.widget).toBe('L')
  })
  it('exportList: the list named IS the widget\'s — "export the Flagged watchlist" → left', () => {
    const out = screenWatchlistWidget({ host: BOARD, ops: [{ action: 'watchlist.exportList', target: 'board', args: { widget: 'R' } }], text: 'export the Flagged watchlist' })
    expect(out?.ops?.[0].args.widget).toBe('L')
  })
  it('no words naming a widget, no requested-list match: still asked ("show Flagged in the watchlist")', () => {
    const out = screenWatchlistWidget({ host: host([wl('L', 0, 'Momentum'), wl('R', 4, 'Momentum')]), ops: [show('L', 'flagged', null)], text: 'show Flagged in the watchlist' })
    expect(out?.ask).toBeTruthy()
  })
})
