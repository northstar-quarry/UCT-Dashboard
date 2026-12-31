// Which cell has the grid's one hidden chart, and what a cell's search names for it (gridTypedLayer.js), every reader a stand-in.
//   L1 no layer where there is none to have   L2 one place on the grid's board, and none for the cells without it
//   L3 it moves with the keyboard, and waits for a cell that has no chart yet
//   T1 a copy on the device: named once the text holds, at once when nothing else can be meant   T2 a copy that does not paint or is short: not
//   T3 not while another cell has the layer, nor once the chart shows something else   T4 closed: taken back; closed on a pick: it stands
//   T5 no copy: named once the warm brought its rows   T6 a coin is asked for every hour   T7 a chart on a chosen day: nothing
//   T8 with the early reading on (pressNameAheadOn), the name waits for the letter's own paint, as on the boards
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = vi.hoisted(() => ({ paints: true, rows: 9999, reads: [], names: {}, warm: [], log: [], window: null, device: true }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => P.device }))
vi.mock('../../../data/barStore/prefetch', async (orig) => ({ ...(await orig()),
  deviceWarm: (s, tf, o) => { P.reads.push([s, tf, o?.showExtended]); return Promise.resolve(true) }, deviceAhead: async () => true,
  devicePaints: () => P.paints, heldPaints: () => false, heldRows: () => P.rows,
  typedAhead: (more, tfs) => { P.log.push(['ahead', more, tfs]) }, typedAheadEnd: (o) => { P.log.push(['end', o.chosen]) },
  warmTypedSymbol: (s, tf, o) => { P.warm.push([s, tf, o.showExtended]); return Promise.resolve('fetched') }, prepareTypedDaily: async () => {},
  deepJoinedFor: async () => {}, deepPending: () => false, lakeJoined: async () => {},
}))
vi.mock('../../../components/chart/viewWindow', async (orig) => ({ ...(await orig()), viewWindowOfMemberDate: () => P.window }))
vi.mock('../../../components/chart/neighborFrames', async (orig) => ({ ...(await orig()),
  publishTypedNext: (c, s, o) => { P.names[c] = s; P.log.push(['name', c, s, ...(o?.decided ? ['decided'] : [])]) },
  typedNextFor: (c) => P.names[c] ?? null, typedNextDecided: () => false,
}))
import { createCellTyping, createGridLayer } from './gridTypedLayer'
import { acquireShadow, __setDoubleBufferForTests } from '../../../components/chart/doubleBuffer'
import { createBoardVisibility } from '../../../components/chart/boardVisibility'
import { __setGridTypedLayerForTests, __setPressNameAheadForTests } from '../../../components/chart/pressSwitch'

const pass = async (ms) => { await vi.advanceTimersByTimeAsync(ms) }
const names = () => P.log.filter((x) => x[0] === 'name')
beforeEach(() => {
  vi.useFakeTimers(); Object.assign(P, { paints: true, rows: 9999, reads: [], names: {}, warm: [], log: [], window: null, device: true })
  __setGridTypedLayerForTests(true); __setDoubleBufferForTests(true); __setPressNameAheadForTests(false)
})
afterEach(() => { vi.useRealTimers(); __setGridTypedLayerForTests(null); __setDoubleBufferForTests(null); __setPressNameAheadForTests(null); delete navigator.deviceMemory })

describe('the one layer', () => {
  const memory = (gb) => Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: gb })
  it('L1 switch, double buffer, memory', () => {
    expect(createGridLayer(null)).toBeTruthy()
    memory(8); expect(createGridLayer(null), '8 GB').toBeTruthy()
    memory(4); expect(createGridLayer(null), '4 GB').toBe(null)
    delete navigator.deviceMemory
    __setDoubleBufferForTests(false); expect(createGridLayer(null)).toBe(null); __setDoubleBufferForTests(true)
    __setGridTypedLayerForTests(false); expect(createGridLayer(null)).toBe(null)
  })

  it.each([['a kept board', () => createBoardVisibility({ layer: true, kept: true, current: true })], ['no board', () => null]])('L2 room for one, on %s', (_, make) => {
    const board = make(), g = createGridLayer(board)
    expect(acquireShadow(g.none, {})).toBe(null)
    const release = acquireShadow(g.one, {})
    expect(release).toBeTypeOf('function')
    expect(acquireShadow(g.one, {}), 'the second').toBe(null)
    release()
    expect(acquireShadow(g.one, {}), 'given back').toBeTypeOf('function')
    if (!board) return
    expect(acquireShadow(board, {}), 'the board\'s own places are its own').toBeTypeOf('function')
    const heard = []
    g.none.subscribe(() => heard.push(g.none.state))
    board.away = true; board.set('hidden')
    expect([heard, g.one.state, g.one.away, g.one.kept, g.one.layer]).toEqual([['hidden'], 'hidden', true, true, true])
  })

  it('L3 the keyboard moves', () => {
    const g = createGridLayer(null), log = []
    const cell = (id) => g.join(id, (on) => log.push([id, on]))
    const leave = cell('a'); cell('b')
    g.take('a'); g.take('a'); g.take('b')
    expect([log, g.holds('a'), g.holds('b')]).toEqual([[['a', true], ['a', false], ['b', true]], false, true])
    g.take('c')          // an empty cell: its chart comes with its first ticker
    cell('c')
    expect(log.slice(3)).toEqual([['b', false], ['c', true]])
    leave(); g.take('a')
    expect(log.slice(5), 'a chart that is gone is told nothing').toEqual([['c', false]])
  })
})

describe('what a cell names', () => {
  let shows, own, search
  beforeEach(() => {
    shows = { sym: 'NVDA', tf: 'D', ext: false, member: {} }
    own = { onTypedIntent: vi.fn(), onTypedCandidates: vi.fn(), onTypedLocal: vi.fn() }
    search = createCellTyping(() => shows).search(own)
  })
  it('T1 the device\'s copy', async () => {
    search.onTypedLocal(['TSLA', 'TSM'], { ahead: 'TSLA' })
    await pass(20); expect(names(), 'it may still be another').toEqual([])
    await pass(100); expect(names()).toEqual([['name', 'NVDA', 'TSLA']])
    search.onTypedLocal(['META'], { decided: true })
    await pass(0); expect(names().at(-1)).toEqual(['name', 'NVDA', 'META', 'decided'])
    expect(own.onTypedLocal, 'the search\'s own reads leave as before').toHaveBeenCalledTimes(2)
    search.onTypedLocal(['T', 'TSLA'], { more: ['TSM', 'TXN'] })
    expect(P.log.at(-1)).toEqual(['ahead', ['TSM', 'TXN'], ['D']])
    search.onTypedLocal(['TSLA'], { decided: true })
    expect(P.log, 'decided: what the letters before still had waiting is not sent').toContainEqual(['end', true])
  })
  it('T2 one that does not paint, or is short', async () => {
    P.paints = false; search.onTypedLocal(['TSLA'], { decided: true }); await pass(200)
    P.paints = true; P.rows = 0; search.onTypedLocal(['META'], { decided: true }); await pass(200)
    expect(names()).toEqual([])
  })
  it('T3 another cell has the layer, or the chart moved', async () => {
    search.onTypedLocal(['TSLA']); search.onTypedCandidates(['TSLA'])
    shows = null; await pass(300)
    search.onTypedLocal(['META'], { decided: true }); search.onTypedIntent('META'); await pass(300)
    expect(names()).toEqual([])
    expect([own.onTypedCandidates, own.onTypedIntent].map((f) => f.mock.calls.length), 'its warms run as before').toEqual([1, 1])
    shows = { sym: 'NVDA', tf: 'D', ext: false, member: {} }
    search.onTypedLocal(['TSLA']); shows = { ...shows, tf: 'W' }; await pass(300)
    expect(names()).toEqual([])
  })
  it('T4 closed', async () => {
    search.onTypedLocal(['TSLA'], { decided: true }); await pass(0)
    search.onTypedLocal(null); search.onTypedCandidates(null)
    expect(P.names.NVDA).toBe(null)
    P.device = false; search.onTypedCandidates(['META']); await pass(0)
    expect(P.names.NVDA, 'named by its rows').toBe('META')
    search.onTypedCandidates(null)
    expect(P.names.NVDA).toBe(null)
    search.onTypedCandidates(['META']); await pass(0)
    search.onTypedCandidates(null, { selected: true }); search.onTypedLocal(null, { selected: true })
    expect(P.names.NVDA, 'on a pick').toBe('META')
    search.onTypedCandidates(['TSLA']); search.onTypedCandidates([]); await pass(300)
    expect(P.names.NVDA, 'emptied').not.toBe('TSLA')
  })
  it('T5 no copy on the device', async () => {
    P.device = false
    search.onTypedLocal(['TSLA'], { decided: true }); await pass(300)
    expect(names()).toEqual([])
    search.onTypedCandidates(['TSLA', 'TSM']); search.onTypedIntent('TSLA'); await pass(0)
    expect([P.warm, names()]).toEqual([[['TSLA', 'D', false]], [['name', 'NVDA', 'TSLA']]])
  })
  it('T6 a coin', async () => {
    search.onTypedLocal(['BTCUSD'], { decided: true }); search.onTypedIntent('BTCUSD'); await pass(0)
    expect([P.reads[0], P.warm[0]]).toEqual([['BTCUSD', 'D', true], ['BTCUSD', 'D', true]])
  })
  it('T7 a chart on a chosen day', async () => {
    P.window = '2026-01-05'
    search.onTypedLocal(['TSLA'], { decided: true }); search.onTypedCandidates(['TSLA']); await pass(300)
    expect([names(), P.reads, P.warm]).toEqual([[], [], []])
  })
  it('T8 the letter first', async () => {
    __setPressNameAheadForTests(true)
    search.onTypedLocal(['TSLA'], { decided: true })
    await pass(0); expect([P.reads.length, names()], 'read at once, not named yet').toEqual([1, []])
    await pass(40); expect(names()).toEqual([['name', 'NVDA', 'TSLA', 'decided']])
  })
})
