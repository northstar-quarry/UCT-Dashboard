// M1 ON-1 RAIL — a capability that defines `targetsAll(args)` lets the MODEL'S OWN args (copyLook `to: 'all'`) take a step out
// of the per-step target check (stepTargets: a declared set step is never crossed / outside, never T3's unplaced op). That is
// safe ONLY when the member approves every chart it writes: the capability is risk 'confirm' (always its card, decideMode
// 'propose'), and that card NAMES each chart the op writes. This rail enumerates the REGISTRY, so the next capability that
// defines targetsAll is covered at once — it fails until CARD_FIXTURES holds a board + op for it.
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from '../builtins'
import { allCapabilityNames, getCapability } from '../capabilities'
import { planOps, collectTargets, prepareOps } from '../executor'
import { decideMode } from '../policy'
import { makeBoard } from '../__fixtures__/board'

registerBuiltins()

// capability → { world(): { host, state }, op, writes(state) → the labels of every chart the op writes }
const chartBoard = () => {
  const ws = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, type: 'chart', x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, color: 'N', opts: { tf: 'D' } }))
  ws[0].opts.settings = { chartType: 'line', bgMode: 'solid', background: '#101820' }      // the source has a look of its own
  const b = makeBoard(ws, { 'N:a': 'NVDA', 'N:b': 'AMD', 'N:c': 'MSFT', 'N:d': 'TSLA' })
  b.host.prefs = { read: () => ({ chart_settings: null }) }
  return b
}
const CARD_FIXTURES = {
  'chartSetup.copyLook': {
    world: chartBoard,
    op: { action: 'chartSetup.copyLook', target: 'a', args: { from: 'a', to: 'all' } },
    writes: (host) => host.charts.list().filter(c => c.ref !== 'a').map(c => c.label),            // every OTHER chart
  },
}

const withTargetsAll = () => allCapabilityNames().filter(n => typeof getCapability(n)?.targetsAll === 'function')

describe('targetsAll rail: a capability whose args can declare "all charts" is risk confirm and its card names every chart it writes', () => {
  it('the registry has at least one such capability (copyLook), and every one has a card fixture here', () => {
    const names = withTargetsAll()
    expect(names).toContain('chartSetup.copyLook')
    expect(names.filter(n => !CARD_FIXTURES[n])).toEqual([])
  })
  for (const name of Object.keys(CARD_FIXTURES)) {
    it(`${name}: risk 'confirm'`, () => {
      expect(getCapability(name)?.risk).toBe('confirm')
    })
    it(`${name}: the fixture op declares all (targetsAll true); its card is proposed and names each chart it writes`, async () => {
      const f = CARD_FIXTURES[name]
      expect(getCapability(name).targetsAll(f.op.args)).toBe(true)
      const { host } = f.world()
      const ops = [f.op]
      const p = planOps(collectTargets(host, [getCapability(name).target]), ops, await prepareOps(ops), { surface: 'charts' })
      expect(p.ok).toBe(true)
      expect(decideMode('apply', p)).toBe('propose')
      const card = p.lines.join(' ')
      const want = f.writes(host)
      expect(want.length).toBeGreaterThanOrEqual(3)
      for (const label of want) expect(card, `the card names ${label}`).toContain(label)
    })
  }
})
