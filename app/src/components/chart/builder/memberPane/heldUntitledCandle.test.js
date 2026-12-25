// @vitest-environment node
// app/src/components/chart/builder/memberPane/heldUntitledCandle.test.js
//
// A candle its script gives no title is held under the name its row carries. (`heldWithholdLanes.test.js` found it on a published
// script; here on its own, so the rule has a quick rail.)
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { sha256Hex } from '../../engine/ast/parse.js'
import { __permitRuntimePaneForTests } from '../../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../engine/runtimeKill'
import { __admitEveryRunHalfForTests } from '../../engine/runHalfRailSeam'
import { __setHeldWithholdsForTests, __ignoreHeldWithholdsForTests } from '../../engine/heldWithholds'
import { memberPaneDefinition } from './memberPaneDefinition'

const SRC = `//@version=5
indicator("t")
var float s = 0.0
for i = 0 to 2
    s := s * 0.5 + close[i]
plot(s, "S")
ink = close > open ? color.teal : color.red
plotcandle(s, s + 2, s - 2, s + 1, color = ink, wickcolor = ink, bordercolor = ink)
`
const labels = (d) => (d.definition.plots || []).filter((p) => !p.hidden).map((p) => p.label)
const mint = (w) => {
  __setHeldWithholdsForTests({ scripts: w ? [{ sha256: sha256Hex(SRC), withholds: [{ door: 'runtime', evidence: ['c'], ...w }] }] : [] })
  return memberPaneDefinition({ source: SRC, id: 'u_untitled', name: 't' })
}

describe('a candle with no title', () => {
  beforeAll(() => {
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests(); __admitEveryRunHalfForTests()
  })
  afterEach(() => { __ignoreHeldWithholdsForTests() })
  afterAll(() => { vi.unstubAllEnvs() })

  it('is drawn when nothing is held', () => {
    const d = mint(null)
    expect(d.lane).toBe('runtime')
    expect(labels(d)).toEqual(['S', 'plotcandle 1'])
  })
  it.each(['output', 'outputColour'])('is not drawn when its row is held (%s), and is named', (scope) => {
    const d = mint({ scope, title: 'plotcandle 1' })
    expect(labels(d)).toEqual(['S'])
    expect(d.notes.some((n) => n.name === 'plotcandle 1' && /differs from TradingView/.test(n.note))).toBe(true)
  })
  it('stays when another row is held', () => {
    expect(labels(mint({ scope: 'output', title: 'S' }))).toEqual(['plotcandle 1'])
  })
})
