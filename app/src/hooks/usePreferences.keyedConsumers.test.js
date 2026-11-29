// (2026-11-28) THE KEYED READERS' KEY LISTS ARE COMPLETE. A keyed reader holds the defaults and its listed keys only
// (usePreferences.js), so a key its render reads and does not list silently renders as its default. This rail reads each
// keyed consumer's source and fails by name on any use of the prefs object it cannot account for:
//   KC1 every dotted read (`prefs.k`, `prefs?.k`) names a listed key
//   KC1b every bracket read names a listed key (a literal, or a constant whose value is listed)
//   KC1c the object is never spread, destructured, aliased or passed on, except where this rail names the callee and
//        the keys that callee reads; a dependency array is allowed (it reads no key)
//   KC2 NON-VACUITY: the census finds the reads it must, and flags each forbidden shape in a fixture
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(SRC, rel), 'utf8')
const stripComments = (text) => text.split('\n').map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l.replace(/\s\/\/ .*$/, ''))).join('\n')

/** The keys a `const NAME = [...]` list holds: string literals, and constants resolved from the same source. */
function listOf(text, name) {
  const m = text.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))
  if (!m) throw new Error(`${name} not found`)
  return m[1].split(',').map((x) => x.trim()).filter(Boolean).map((x) => resolveKey(text, x))
}
function resolveKey(text, token) {
  const lit = token.match(/^'([^']+)'$/)
  if (lit) return lit[1]
  const c = text.match(new RegExp(`(?:const|export const) ${token} = '([^']+)'`))
  if (c) return c[1]
  return `<unresolved ${token}>`
}

/**
 * Every use of `ident` in `text`, classified. Returns { dotted: Set, bracket: [keyOrToken], unaccounted: [line] }.
 * `passes`: { callee: [keys] } a callee the object may be handed to, with the keys that callee reads.
 */
function census(text, ident, passes = {}) {
  const code = stripComments(text)
  const dotted = new Set()
  const bracket = []
  const unaccounted = []
  const lines = code.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const re = new RegExp(`(^|[^a-zA-Z0-9_$])${ident.replace('$', '\\$')}(?![a-zA-Z0-9_$])`, 'g')
    let m
    while ((m = re.exec(line))) {
      const at = m.index + m[1].length
      const after = line.slice(at + ident.length)
      const before = line.slice(0, at)
      // `x.prefs` is another object's property; `...prefs` (a spread) is this one's, and is flagged below
      if (/\.$/.test(before) && !/\.\.\.$/.test(before)) continue
      let d
      if ((d = after.match(/^\??\.([a-zA-Z_][a-zA-Z0-9_]*)/))) { dotted.add(d[1]); continue }
      if ((d = after.match(/^\??\.?\[\s*([^\]]+?)\s*\]/))) { bracket.push(d[1]); continue }
      // the declaration: `const { prefs, ... } = usePreferences(` / `const { prefs: alias } = usePreferences(`
      if (/usePreferences\(/.test(line) && /const \{[^}]*$/.test(before)) continue
      // a dependency array: `}, [a, prefs, b])`
      if (/\}, \[[^\]]*$/.test(before) && /^[^[]*\]\)/.test(after)) continue
      // a named callee the rail accounts for: `callee({ ..., prefs })` or `callee(prefs)`
      const callee = Object.keys(passes).find((c) => new RegExp(`${c}\\([^)]*$`).test(before))
      if (callee) continue
      unaccounted.push(`${i + 1}: ${line.trim()}`)
    }
  }
  return { dotted, bracket, unaccounted }
}

const CONSUMERS = [
  { file: 'components/StockChart.jsx', list: 'STOCKCHART_PREF_KEYS', ident: 'prefs', must: ['chart_settings'] },
  {
    file: 'components/chart/pane/ChartPane.jsx', list: 'CHARTPANE_PREF_KEYS', ident: 'prefs', must: ['chart_saved_colors'],
    // paneLook.js paneVolumePct reads prefs?.charts_vol_pane_pct, and nothing else of it (KC1d pins that)
    passes: { paneLookProps: ['charts_vol_pane_pct'] },
  },
  { file: 'components/chart/pane/useChartSurfaceSettings.js', list: 'OWN_SURFACE_PREF_KEYS', ident: 'prefs', must: ['chart_settings', 'charts_workspace_layout'] },
  { file: 'pages/charts/widgets/ChartWidget.jsx', list: 'CHART_WIDGET_PREF_KEYS', ident: 'uctPrefs', must: ['chart_templates'] },
  { file: 'pages/Watchlists.jsx', list: 'WATCHLISTS_PREF_KEYS', ident: 'prefs', mustBracket: ['WATCHLIST_SETTINGS_KEY', 'WATCHLIST_PERF_COLS_KEY'] },
  // (2026-11-29) mounted in every chart: keyed, so the /charts group-symbol save re-renders no chart body
  { file: 'components/chart/useIndicatorTours.js', list: 'TOURS_PREF_KEYS', ident: 'prefs', mustBracket: ['INDICATOR_TOURS_PREF'] },
  { file: 'components/chart/ChartSettingsModal.jsx', list: 'CHART_SETTINGS_MODAL_PREF_KEYS', ident: 'prefs', mustBracket: ['CHART_TEMPLATES_KEY'] },
]

describe('keyed preference readers account for every use of their prefs object', () => {
  for (const c of CONSUMERS) {
    it(`KC1 ${c.file}`, () => {
      const text = read(c.file)
      const keys = new Set(listOf(text, c.list))
      const r = census(text, c.ident, c.passes)
      for (const k of c.must || []) expect(r.dotted.has(k), `KC2 NON-VACUITY: the census did not find ${c.ident}.${k}`).toBe(true)
      for (const k of c.mustBracket || []) expect(r.bracket, `KC2 NON-VACUITY: the census did not find ${c.ident}[${k}]`).toContain(k)
      const passed = Object.values(c.passes || {}).flat()
      expect([...r.dotted, ...passed].filter((k) => !keys.has(k)), `${c.file}: dotted reads its ${c.list} does not name`).toEqual([])
      expect(r.bracket.map((t) => resolveKey(text, t)).filter((k) => !keys.has(k)), `${c.file}: bracket reads its ${c.list} does not name`).toEqual([])
      expect(r.unaccounted, `${c.file}: the prefs object is spread, destructured, aliased or passed on`).toEqual([])
    })
  }

  it('KC1d paneLookProps reads nothing of prefs but charts_vol_pane_pct (the key ChartPane lists for it)', () => {
    const text = read('components/chart/pane/paneLook.js')
    const r = census(text, 'prefs', {})
    expect([...r.dotted]).toEqual(['charts_vol_pane_pct'])
  })

  it('KC2 the census flags a spread, a destructure, an alias, a pass-on and an unlisted bracket read', () => {
    const fixture = [
      "const KEYS = ['a']",
      'const { prefs } = usePreferences(true, { keys: KEYS })',
      'const ok = prefs.a',
      'const all = { ...prefs }',
      'const { a, b } = prefs',
      'const p = prefs',
      'doThing(prefs)',
      "const x = prefs['b']",
      'useMemo(() => 1, [prefs])',
      '}, [prefs])',
    ].join('\n')
    const r = census(fixture, 'prefs', {})
    expect([...r.dotted]).toEqual(['a'])
    expect(r.bracket).toEqual(["'b'"])
    expect(r.unaccounted.map((l) => l.split(': ')[1])).toEqual([
      'const all = { ...prefs }', 'const { a, b } = prefs', 'const p = prefs', 'doThing(prefs)', 'useMemo(() => 1, [prefs])',
    ])
  })
})
