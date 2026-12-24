// app/src/components/chart/pane/OlderBarsNote.test.jsx
//
// ⭐⭐ (2026-12-22, `engine/olderBars.js`) THE TWO PLACES THAT SAY "THIS NEEDS OLDER BARS": the notes strip under a chart, and
// a multi-chart cell, which has no strip. Each names the script, on its own chart only, only while it is true.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import AttachedPineDisclosures from './AttachedPineDisclosures'
import OlderBarsNote from './OlderBarsNote'
import * as registry from '../engine/nativeRegistry'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { mergeChartSettings } from '../chartDefaults'
import { OLDER_BARS_SENTENCE, olderBarsAt, resetOlderBars, setOlderBarsSpent, setWantsOlderBars } from '../engine/olderBars'

const AT = olderBarsAt('AAA', 'D', [{ t: '2024-01-02' }])
let settings
beforeEach(() => {
  resetOlderBars()
  const inst = ['one', 'two'].map((n) => {
    const got = memberPaneDefinition({ id: `u_note_${n}`, name: `Script ${n}`, source: '//@version=5\nindicator("T", overlay=true)\nplot(ta.sma(close, 20), "a")' })
    expect(got.ok, got.reason || '').toBe(true)
    return { instanceId: `i:${n}`, defId: registry.installUserDefinitions([got.definition]).installed[0].id, inputs: {}, hidden: false }
  })
  settings = mergeChartSettings({ indicatorInstances: inst })
})
afterEach(() => { cleanup(); for (const n of ['one', 'two']) registry.uninstallUserDefinition(`u_note_${n}`) })

for (const [name, Surface] of [['a multi-chart cell', OlderBarsNote], ['the notes strip', AttachedPineDisclosures]]) {
  it(`${name}: names the short script once its chart has nothing more to ask for, and takes it back`, () => {
    const { container } = render(<Surface settings={settings} noticeScope="c0" />)
    const says = () => container.textContent.includes(OLDER_BARS_SENTENCE)
    act(() => setWantsOlderBars('i:one', 'plots', AT, 'c0'))
    expect(says(), 'it may still ask').toBe(false)
    act(() => setOlderBarsSpent(AT, 'c1'))
    expect(says(), 'another chart').toBe(false)
    act(() => setOlderBarsSpent(AT, 'c0'))
    expect(says()).toBe(true)
    expect(container.textContent).toContain('Script one')
    expect(container.textContent).not.toContain('Script two')
    act(() => setWantsOlderBars('i:one', 'plots', null, 'c0'))
    expect(says()).toBe(false)
  })
}
