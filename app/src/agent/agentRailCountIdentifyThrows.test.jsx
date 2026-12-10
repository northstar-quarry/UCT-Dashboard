// AUDIT-2 hold (12-09) B8: wordsIdentify FAILS CLOSED. While it judges the ops outside the count's covering action, the chart
// adapter's list() throws (the deixis reader is wrapped in THIS file only: the count-aside call gets a host whose charts.list()
// throws; every other caller, and every other rail, sees the real board). The count card must stay: nothing is written.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

const box = { throwing: false, thrown: 0 }
vi.mock('./deixis', async (orig) => {
  const real = await orig()
  return {
    ...real,
    screenUnnamedTargets: (args) => {
      if (!box.throwing || !args?.ignoreCount) return real.screenUnnamedTargets(args)
      const host = { ...args.host, charts: { ...args.host.charts, list: () => { box.thrown++; throw new Error('adapter list() failed') } } }
      return real.screenUnnamedTargets({ ...args, host })
    },
  }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
const { registerCatalog } = await import('./qa/capabilityRegression/testing/registry')
const { pinClock } = await import('./qa/capabilityRegression/testing/clock')
const { mountCase, faithful } = await import('./qa/capabilityRegression/testing/harness')
pinClock()
await registerCatalog()
afterEach(() => { box.throwing = false; box.thrown = 0; vi.restoreAllMocks(); cleanup() })

const TF = (c, tf) => ({ action: 'chart.setTimeframe', target: c, args: { timeframe: tf } })
const SCALE = (c) => ({ action: 'chart.setScale', target: c, args: { scale: 'log' } })
const tfOf = (m, id) => m.board.state.widgets.find(x => x.id === id)?.opts?.tf ?? null
const optsOf = (m, id) => JSON.stringify(m.board.state.widgets.find(x => x.id === id)?.opts || null)
const W = 'set both top charts to weekly and the bottom right one to log'
async function play(throwing) {
  const m = mountCase('FOUR', {})
  box.throwing = throwing
  m.p.st.envelopes.push(faithful(m.p, { ops: [TF('c1', 'W'), TF('c2', 'W'), SCALE('c4')] }))
  await m.say(W)
  await m.p.idle()
  return m
}
describe('AUDIT-2 B8: a throw while judging the uncovered ops keeps the count card', () => {
  it('control: the same identified plan applies when nothing throws', async () => {
    const m = await play(false)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2')]).toEqual(['W', 'W'])
    expect(screen.queryAllByTestId('agent-proposal').length).toBe(0)
  }, 60000)
  it('list() throws inside wordsIdentify → the card stays, nothing written', async () => {
    const m = await play(true)
    expect(box.thrown).toBeGreaterThan(0)                                             // the throw really happened on this path
    const carded = screen.queryAllByTestId('agent-proposal').length > 0
    const said = (() => { try { return screen.getByTestId('agent-transcript').textContent } catch { return '' } })()
    expect(carded || /You said 2 charts|check this first|Which/.test(said), said.slice(-300)).toBe(true)
    expect([tfOf(m, 'c1'), tfOf(m, 'c2'), tfOf(m, 'c4')]).toEqual([null, null, null])
    expect(optsOf(m, 'c4')).toBe(optsOf(m, 'c3'))
  }, 60000)
})
