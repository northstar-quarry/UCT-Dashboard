// (2026-11-28) THE KEYED READERS' KEY LISTS ARE COMPLETE. A keyed reader holds the defaults and its listed keys only
// (usePreferences.js), so a key its render reads and does not list silently renders as its default. This rail reads each
// keyed consumer's source and fails by name on a `prefs.<key>` read its list does not name.
//   KC1 every dotted prefs read in each keyed consumer is in its key list
//   KC2 NON-VACUITY: the census finds the reads it must (the scan cannot pass by finding nothing)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(SRC, rel), 'utf8')
const listOf = (text, name) => {
  const m = text.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))
  if (!m) throw new Error(`${name} not found`)
  return m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean)
}
const dottedReads = (text, ident) => {
  const out = new Set()
  const re = new RegExp(`\\b${ident}\\??\\.([a-z][a-z0-9_]*)\\b`, 'g')
  let m
  while ((m = re.exec(text))) out.add(m[1])
  return out
}

const CONSUMERS = [
  { file: 'components/StockChart.jsx', list: 'STOCKCHART_PREF_KEYS', ident: 'prefs', must: ['chart_settings'] },
  { file: 'components/chart/pane/ChartPane.jsx', list: 'CHARTPANE_PREF_KEYS', ident: 'prefs', must: ['chart_saved_colors'], extra: ['charts_vol_pane_pct'] },
  { file: 'components/chart/pane/useChartSurfaceSettings.js', list: 'OWN_SURFACE_PREF_KEYS', ident: 'prefs', must: ['chart_settings', 'charts_workspace_layout'] },
  { file: 'pages/charts/widgets/ChartWidget.jsx', list: 'CHART_WIDGET_PREF_KEYS', ident: 'uctPrefs', must: ['chart_templates'] },
]

describe('keyed preference readers list every key they read', () => {
  for (const c of CONSUMERS) {
    it(`KC1 ${c.file}`, () => {
      const text = read(c.file)
      const keys = new Set(listOf(text, c.list))
      const reads = dottedReads(text.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'), c.ident)
      for (const k of c.must) expect(reads.has(k), `KC2 NON-VACUITY: the census did not find ${c.ident}.${k}`).toBe(true)
      const missing = [...reads, ...(c.extra || [])].filter((k) => !keys.has(k))
      expect(missing, `${c.file} reads preference keys its ${c.list} does not name`).toEqual([])
    })
  }
  it('KC1 pages/Watchlists.jsx reads its preferences only through its two listed keys', () => {
    const text = read('pages/Watchlists.jsx')
    const code = text.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    expect(dottedReads(code, 'prefs').size, 'Watchlists reads a dotted preference key no list names').toBe(0)
    const brackets = new Set([...code.matchAll(/\bprefs\?\.\[([A-Z_]+)\]/g)].map((m) => m[1]))
    expect([...brackets].sort()).toEqual(['WATCHLIST_PERF_COLS_KEY', 'WATCHLIST_SETTINGS_KEY'])
    expect(code).toMatch(/const WATCHLISTS_PREF_KEYS = \[WATCHLIST_SETTINGS_KEY, WATCHLIST_PERF_COLS_KEY\]/)
  })
})
