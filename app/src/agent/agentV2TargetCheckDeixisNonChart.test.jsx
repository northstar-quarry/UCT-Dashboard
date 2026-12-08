// AUDIT-2 (12-08, T24 equivalence): screenDeicticOps on a step that writes NO chart. The v2 target check returns early when no chart
// is written (useAgent v2TargetCheckRef `if (!written.size) return null`); AUDIT-2 accepted that line as equivalent for the spatial,
// unnamed and ticker rails but not for the deictic one (clauseTargets runs before any chart filter). This pins the deictic rail
// directly: pointing words + a watchlist add (no chart written) on a four-chart board, no click → no ask, no refuse, no aim.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'
import { screenDeicticOps } from './deixis'
import { getCapability, getTargetKind } from './capabilities'
import { fastParse } from './fastPath'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

describe('screenDeicticOps never objects to a step that writes no chart', () => {
  it.each([
    ['add this stock to my swing list'], ['put that one on my list'], ['add this one to my watchlist'], ['add it to my list'],
  ])('FOUR, no click: "%s" + watchlist.add → no ask / refuse / aim', (text) => {
    const p = setupPanel()
    const { h } = p.mount(...FOUR(), { watchlists: [{ id: 'wl1', name: 'Swing', symbols: ['MSFT'] }] })
    const wl = getTargetKind('watchlist').list(h)[0]?.ref
    expect(wl).toBeTruthy()
    const ops = [{ action: 'watchlist.add', target: wl, args: { symbols: ['SPY'] } }]
    for (const subject of [null, h.charts.list()[1].ref]) {
      const r = screenDeicticOps({ host: h, ops, text, getTargetKind, getCapability, parse: fastParse, subject })
      expect(r?.ask ?? null).toBe(null)
      expect(r?.refuse ?? null).toBe(null)
      expect(r?.aim ?? null).toBe(null)
    }
  })
})
