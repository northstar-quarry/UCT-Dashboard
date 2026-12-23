// The default values moved out of chartDefaults.js VERBATIM (Lane E2, 2026-12-23). chartDefaults re-exports them, so
// every chart surface reads the very same objects: one source, and no chart behaviour moved.
import { describe, it, expect } from 'vitest'
import * as values from './chartDefaultValues'
import * as defaults from './chartDefaults'
import { readOverrides as leafRead } from '../../lib/readShortcutOverrides'
import { readOverrides } from '../../lib/shortcutOverrides'

describe('chartDefaultValues is the one source of the chart default values', () => {
  it('chartDefaults re-exports the same objects (identity, not a copy)', () => {
    for (const name of ['CHART_DEFAULTS', 'PRESETS', 'CHART_TYPE_OPTIONS']) {
      expect(values[name], name).toBeTruthy()
      expect(defaults[name], name).toBe(values[name])
    }
    // the merge still builds on them: an empty blob merges to the default look
    const cs = defaults.mergeChartSettings({})
    expect(cs.background).toBe(values.CHART_DEFAULTS.background)
    expect(cs.preset).toBe(values.CHART_DEFAULTS.preset)
    expect(defaults.chartDefaultsForTheme('dark')).toBe(values.CHART_DEFAULTS)
  })

  it('the shortcut-overrides reader is one function', () => {
    expect(readOverrides).toBe(leafRead)
    expect(readOverrides('{"x":"Alt+K"}')).toEqual({ x: 'Alt+K' })
    expect(readOverrides('nope')).toEqual({})
  })
})
