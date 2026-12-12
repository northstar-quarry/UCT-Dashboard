// app/src/components/chart/engine/__tests__/vendorHarness/candleV4Defaults.rt0.test.js
//
// ⭐⭐ v4 CANDLE / BAR DEFAULT COLOURS (#4836's captures, `vw-candle-v4-colours-{rddt,spy}-1d-2026-12-11`):
// a v4 `plotcandle` that does not write a colour is drawn in TradingView's default for it (body #2962FF,
// wick #737375, border #000000; a `plotbar` #2962FF), read off the capture's `study.ohlcPlotState`.
// K1 / B1 write none; K3 (series body) and K4 (own-alpha body) write no wick or border. Graded on every bar,
// production (runtime pane dark: the host lane).
import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'

vi.setConfig({ testTimeout: 600000 })
vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '0')
const { runHarness, REPO } = await import('./harness')

describe('v4 candle default colours, production lane', () => {
  for (const sym of ['rddt', 'spy']) {
    it(`vw-candle-v4-colours-${sym}: every item MATCHes, the default-colour candles included`, () => {
      const run = runHarness([path.join(REPO, `tests/fixtures/vendor/harness/vw-candle-v4-colours-${sym}-1d-2026-12-11.json`)])
      const r = run.results[0]
      for (const t of ['K1_default', 'K3_series_body', 'K4_own_alpha', 'B1_default']) {
        const p = r.plots.find((x) => x.title === `${t} close`)
        expect(p, t).toBeTruthy()
        expect(p.verdict, `${t}: ${p.reason}`).toBe('MATCH')
      }
      expect(r.verdict, r.reason).toBe('MATCH')
    })
  }
})
