// REF-SHIFT-1206 fix 3 · planner v2: a step reports only the refs IT created, and an `as` alias binds to the object the
// creating step was asked for (its kind + identifying args), never "the first new object of that kind".
//   • `added` = this step's own before/after diff, not turn start vs now: a target that ARRIVES mid-turn (a list made on
//     the Watchlists page or another tab while a card waits) is never reported as made by whichever step ran next (S4).
//   • bindAlias: exactly one created object of the kind matching the step's identifying args binds the alias; none or
//     several leave it unbound, so a later step naming it fails closed ("That target is not on the workspace").
// Scripted STEP-1 server through the real panel (panelHarness); planner v2 stays OFF in production.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { pickCreated, aliasOf, mayMake } from './steps'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// G1 pin: the context refresh can be made to throw ONCE (the step's own snapshotRefs) — every other call is the real one
const refreshFault = { armed: 0 }
vi.mock('./capabilities', async (orig) => {
  const real = await orig()
  return { ...real, refreshContext: (...a) => { if (refreshFault.armed > 0) { refreshFault.armed--; return Promise.reject(new Error('refresh failed')) } return real.refreshContext(...a) } }
})
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const libRef = (c) => { const s = c.body.context.watchlistLibrary; return Array.isArray(s) ? s[0].ref : s.ref }
const listsOf = (board) => board.state.server.lists.map(l => [l.name, l.items.map(i => i.sym)])
const reported = (srv) => [...srv.results, ...srv.resumes].flatMap(r => r.added || [])

async function run(script, lists, between = null, setup = null) {
  _resetAgentConfig()
  const p = setupPanel()
  const srv = installStepServer(p, script)
  const mounted = p.mount(...TWO(), { watchlists: lists })
  srv.board = mounted.board                                   // script steps may change the board mid-turn
  setup?.(mounted.board)
  const settled = () => waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
  await mounted.say('make a Fresh list and put AMD in it')
  await settled()
  if (between === 'card') {
    if (screen.queryAllByTestId('agent-proposal').length) { await mounted.say('do it'); await settled() }
  } else if (between) {
    between(mounted.board)
    await mounted.say('do it')
    await settled()
  }
  return { srv, board: mounted.board, said: () => String(p.transcript?.() || '') }
}

describe('planner v2: a step reports only what IT created; an alias binds by the created object\'s spec', () => {
  it('S4: a list that arrives while the card waits is never reported as created (not by the approval, not by watchlist.add); AMD lands in Fresh', async () => {
    const { srv, board } = await run([
      (c) => ({ action: 'watchlist.create', target: libRef(c), args: { name: 'Fresh', as: 'nl' }, mode: 'propose' }),
      () => ({ action: 'watchlist.add', target: 'nl', args: { symbols: ['AMD'] } }),
      { reply: 'Done.' },
    ], [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }],
    (b) => b.state.server.lists.unshift({ id: 'wl0', name: 'Older', origin: null, items: [] }))
    const labels = reported(srv).map(a => a.label)
    expect(labels.some(l => /Older/.test(l))).toBe(false)
    expect(srv.results.find(r => r.status === 'done' && r.added)?.added || []).toEqual([])   // watchlist.add made nothing
    expect(listsOf(board)).toEqual(expect.arrayContaining([['Fresh', ['AMD']], ['Older', []]]))
  }, 40000)

  it('an arrival already LOADED before a creating step runs (mid-turn) is not reported by that step; the alias still binds Fresh', async () => {
    const swing = (c) => (c.body.context.watchlists || []).find(w => /Swing/.test(w.label || w.name || ''))?.ref
    const { srv, board } = await run([
      (c) => ({ action: 'watchlist.add', target: swing(c), args: { symbols: ['MSFT'] } }),
      (c) => {
        // a list made on another page arrives (and is loaded) between step 1 and step 2
        c.board.state.server.lists.unshift({ id: 'wl0', name: 'Older', origin: null, items: [] }); c.board.state.manual('wl1', () => {})
        return { action: 'watchlist.create', target: libRef(c), args: { name: 'Fresh', as: 'nl' } }
      },
      () => ({ action: 'watchlist.add', target: 'nl', args: { symbols: ['AMD'] } }),
      { reply: 'Done.' },
    ], [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }], 'card')
    expect(reported(srv).map(a => a.label)).not.toContain('Older')
    expect(reported(srv).map(a => a.label)).toContain('Fresh')
    expect(Object.fromEntries(listsOf(board)).Fresh).toEqual(['AMD'])
    expect(Object.fromEntries(listsOf(board)).Older).toEqual([])
  }, 40000)

  it('an object of ANOTHER kind first appearing during a step’s own run (a chart, while watchlist.create writes) is not reported: the step declares it makes lists only', async () => {
    let arrived = false
    const { srv, board } = await run([
      (c) => ({ action: 'watchlist.create', target: libRef(c), args: { name: 'Fresh', as: 'nl' } }),
      () => ({ action: 'watchlist.add', target: 'nl', args: { symbols: ['AMD'] } }),
      { reply: 'Done.' },
    ], [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }], 'card', (b) => {
      // another tab adds a chart to this board while the list is being created: it lands DURING the step
      b.state.server.failOn = (method, path) => {
        if (!arrived && method === 'POST' && path === '/api/watchlists') {
          arrived = true
          b.state.widgets = [...b.state.widgets, { id: 'w-chart-77', type: 'chart', color: 'N', opts: {}, x: 0, y: 0, w: 2, h: 3 }]
          b.state.groupSyms = { ...b.state.groupSyms, 'N:w-chart-77': 'TSLA' }
        }
        return false
      }
    })
    expect(arrived).toBe(true)
    expect(reported(srv).map(a => a.kind)).not.toContain('chart')
    expect(reported(srv).map(a => a.label)).toContain('Fresh')
    expect(Object.fromEntries(listsOf(board)).Fresh).toEqual(['AMD'])
  }, 40000)

  it('two creates of the same kind in one plan group: each alias names ITS list (never both the first)', async () => {
    const { srv, board } = await run([
      (c) => ({ group: [
        { action: 'watchlist.create', target: libRef(c), args: { name: 'One', as: 'x' } },
        { action: 'watchlist.create', target: libRef(c), args: { name: 'Two', as: 'y' } },
      ] }),
      () => ({ action: 'watchlist.add', target: 'y', args: { symbols: ['AMD'] } }),
      () => ({ action: 'watchlist.add', target: 'x', args: { symbols: ['NVDA'] } }),
      { reply: 'Done.' },
    ], [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }],
    (b) => {})                                                 // approve whatever card the creates raised
    const lists = Object.fromEntries(listsOf(board))
    expect(lists.Two).toEqual(['AMD'])
    expect(lists.One).toEqual(['NVDA'])
    expect(srv.results.filter(r => r.status === 'done').length).toBeGreaterThanOrEqual(2)
  }, 40000)

  it('G1 no snapshot (the approval’s refresh throws): the approved create is done but reports NOTHING, and binds NO alias', async () => {
    const { srv, board } = await run([
      (c) => ({ action: 'watchlist.create', target: libRef(c), args: { name: 'Fresh', as: 'nl' }, mode: 'propose' }),
      () => ({ action: 'watchlist.add', target: 'nl', args: { symbols: ['AMD'] } }),
      { reply: 'Done.' },
    ], [{ id: 'wl1', name: 'Swing', symbols: ['AAPL'] }],
    () => { refreshFault.armed = 1 })                          // the approval's snapshot (beforeCard) is the next refresh
    expect(refreshFault.armed).toBe(0)                                                        // the fault was taken
    // the approved card ran and is reported done, with NO new-ref claim (fail closed: no snapshot → nothing reported)
    expect(srv.resumes.map(r => [r.status, r.added])).toEqual([['done', null]])
    expect(reported(srv)).toEqual([])
    // and NO alias: the next step naming "nl" fails closed; the list made is there, untouched
    expect(srv.results.find(r => r.id === 's2')).toMatchObject({ status: 'refused', refusal: expect.stringMatching(/That target is not on the workspace/) })
    expect(Object.fromEntries(listsOf(board)).Fresh).toEqual([])
  }, 40000)

  it('unit pickCreated: kind + identifying args; exactly one match binds; none or several fail closed (null)', () => {
    const al = aliasOf({ action: 'watchlist.create', args: { name: 'Fresh', as: 'nl' } })
    expect(al).toMatchObject({ alias: 'nl', kind: 'watchlist', ident: { name: 'Fresh' } })
    const w = (ref, name, kind = 'watchlist') => ({ ref, kind, snap: { name } })
    expect(pickCreated(al, [w('w9', 'Older'), w('w10', 'Fresh')])).toBe('w10')                 // not the first of the kind
    expect(pickCreated(al, [w('w10', ' fresh ')])).toBe('w10')                                  // case / space folded
    expect(pickCreated(al, [w('w9', 'Older')])).toBe(null)                                      // none → unbound
    expect(pickCreated(al, [w('w9', 'Fresh'), w('w10', 'Fresh')])).toBe(null)                    // several → unbound
    expect(pickCreated(al, [w('c3', 'Fresh', 'chart')])).toBe(null)                              // wrong kind
    expect(pickCreated(al, [])).toBe(null)
    // a chart made by widget.add: the kind IS the type, so one new chart binds; two new charts do not
    const ch = aliasOf({ action: 'widget.add', args: { type: 'chart', as: 'new1' } })
    expect(ch).toMatchObject({ alias: 'new1', kind: 'chart', ident: {} })
    expect(pickCreated(ch, [{ ref: 'c3', kind: 'chart', snap: {} }])).toBe('c3')
    expect(pickCreated(ch, [{ ref: 'c3', kind: 'chart', snap: {} }, { ref: 'c4', kind: 'chart', snap: {} }])).toBe(null)
  })
})

describe('mayMake: the kinds a step may have created come from its own capability\u2019s declaration', () => {
  it('a creator declares its kinds; a step that only changes a target declares none', () => {
    expect([...mayMake([{ action: 'watchlist.add', args: { symbols: ['AMD'] } }])]).toEqual([])
    expect([...mayMake([{ action: 'chart.setSymbol', args: { symbol: 'AMD' } }])]).toEqual([])
    expect([...mayMake([{ action: 'watchlist.create', args: { name: 'Fresh' } }])]).toEqual(['watchlist'])
    expect(mayMake([{ action: 'widget.add', args: { type: 'chart' } }]).has('chart')).toBe(true)
    expect(mayMake([{ action: 'widget.add', args: { type: 'chart' } }]).has('watchlist')).toBe(false)
    expect(mayMake([{ action: 'widget.addCharts', args: {} }]).has('indicatorEdits')).toBe(true)
    expect(mayMake([{ action: 'alert.create', args: {} }]).has('alert')).toBe(true)
    // a plan group: the union of its steps' declarations
    expect([...mayMake([{ action: 'watchlist.create', args: { name: 'A' } }, { action: 'watchlist.add', args: {} }])]).toEqual(['watchlist'])
    expect([...mayMake([{ action: 'no.such' }])]).toEqual([])
  })
})
