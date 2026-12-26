// app/src/components/chart/engine/legendReadingMend.test.js
//
// (2026-12-22) WHAT THE DOOR'S LEGEND MEND CHANGES ON THE CHART (`api/services/door_legend_reading.py`): `legend: true`
// added to a named `value` output of a build that only draws. The value becomes a reading beside the indicator's name;
// it is still not drawn, and a band between two such values is the same band.
import { describe, it, expect } from 'vitest'
import { plotsFromScriptMeta } from './jsLane/scriptDrawings'

const meta = (legend) => ({
  name: 'Prior range',
  pane: 'price',
  outputs: {
    top: { type: 'value', label: 'Range top', ...(legend ? { legend: true } : {}) },
    bot: { type: 'value', label: 'Range bottom', ...(legend ? { legend: true } : {}) },
    band: { type: 'fill', label: 'Range', between: ['top', 'bot'], color: '#facc1533' },
  },
})
const byKey = (plots, key) => plots.find((p) => p.key === key)

describe('a named value the door declares for the legend', () => {
  const { plots: before, paints: paintsBefore } = plotsFromScriptMeta(meta(false))
  const { plots: after, paints: paintsAfter } = plotsFromScriptMeta(meta(true))

  it('reads under its own name and draws nothing', () => {
    for (const key of ['top', 'bot']) {
      expect(byKey(before, key).hidden).toBe(true)
      const p = byKey(after, key)
      expect(p.readingOnly).toBe(true)
      expect(p.hidden).toBeUndefined()
      expect(p.lastValueVisible).toBe(false)
    }
    expect(byKey(after, 'top').legend.label).toBe('Range top')
    expect(byKey(after, 'bot').legend.label).toBe('Range bottom')
  })

  it('CONTROL: the band between them, and every other plot, is the same', () => {
    const rest = (plots) => plots.filter((p) => p.key !== 'top' && p.key !== 'bot')
    expect(rest(after)).toEqual(rest(before))
    expect(rest(after).some((p) => p.fill && p.fill.with === 'bot')).toBe(true)
    expect(after.map((p) => p.key)).toEqual(before.map((p) => p.key))
    expect(paintsAfter).toEqual(paintsBefore)
  })
})
