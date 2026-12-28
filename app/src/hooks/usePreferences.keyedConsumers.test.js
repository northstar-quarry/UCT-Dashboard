// (2026-11-28) THE KEYED READERS' KEY LISTS ARE COMPLETE. A keyed reader holds the defaults and its listed keys only
// (usePreferences.js), so a key its render reads and does not list silently renders as its default. This rail reads each
// keyed consumer's source and fails by name on any use of the prefs object it cannot account for:
//   KC1 every dotted read (`prefs.k`, `prefs?.k`) names a listed key
//   KC1b every bracket read names a listed key (a literal, or a constant whose value is listed)
//   KC1c the object is never spread, destructured, aliased or passed on, except where this rail names the callee and
//        the keys that callee reads; a dependency array is allowed (it reads no key)
//   KC2 NON-VACUITY: the census finds the reads it must, and flags each forbidden shape in a fixture
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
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
      // ...or one on a line of its own (a multi-line useMemo): `    [prefs, placedTheme],`
      if (/^\s*\[[^\]]*\],?\s*$/.test(line)) continue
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
  // (2026-12-02, key-task census: the board's saves of its layout and linked tickers re-rendered every reader on the
  // page) every other reader on /charts, and the shared hooks and shell it mounts
  ...[
    // (2026-12-05) cells draw ChartPane's look: paneLookProps / paneVolumePct read prefs?.charts_vol_pane_pct only (KC1d)
    ['pages/charts/grid/GridChartCell.jsx', { must: ['chart_settings'], passes: { paneLookProps: ['charts_vol_pane_pct'], paneVolumePct: ['charts_vol_pane_pct'] } }],
    ['pages/charts/grid/MultiChartGrid.jsx', { must: ['chart_settings', 'chart_saved_colors'] }],
    ['pages/charts/grid/useMultiChartState.js', { must: ['multichart_state'] }],
    ['pages/charts/LayoutDock.jsx', { mustBracket: ['DOCK_PREF'] }],
    ['pages/charts/PeriodSortPanel.jsx', { mustBracket: ['WATCHLIST_SETTINGS_KEY'] }],
    ['pages/charts/widgets/AiSearchWidget.jsx', { mustBracket: ['AIS_SETTINGS_KEY'] }],
    ['pages/charts/widgets/AlertsWidget.jsx', { must: ['theme'] }],
    // captures/breadthCapture.js breadthCaptureSettings reads prefs?.[BREADTH_WIDGET_SETTINGS_KEY] and nothing else (KC1e)
    ['pages/charts/widgets/BreadthWidget.jsx', { passes: { breadthCaptureSettings: ['<unresolved BREADTH_WIDGET_SETTINGS_KEY>'] } }],
    ['pages/charts/widgets/CalendarWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/EtfHoldingsPanel.jsx', { mustBracket: ['WATCHLIST_SETTINGS_KEY'] }],
    ['pages/charts/widgets/FundamentalsWidget.jsx', { mustBracket: ['FUNDAMENTALS_SETTINGS_KEY'] }],
    ['pages/charts/widgets/NewsWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/NotebookWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/OptionsFlowWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/PeriodSortWidget.jsx', { mustBracket: ['WATCHLIST_SETTINGS_KEY'] }],
    ['pages/charts/widgets/ProfileWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/TradeExchangeNewsWidget.jsx', { must: ['theme'] }],
    ['pages/charts/widgets/VolumeScanWidget.jsx', { must: ['volume_scan_lists'] }],
    ['components/chart/IndicatorPalette.jsx', { must: ['indicator_templates'] }],
    // (ROUND-3 #7, lane CH) the templates reader moved into the hook the desktop bar and the phone sheet share
    ['components/chart/useIndicatorTemplateActions.js', { must: ['indicator_templates'] }],
    ['components/chart/useTracingsSync.js', { mustBracket: ['PREF_KEY'] }],
    ['hooks/usePlacedTheme.js', { must: ['theme'] }],
    ['hooks/useSavedColors.js', { must: ['chart_saved_colors'] }],
    ['hooks/useMyTickers.js', { must: ['calendar_mystocks_sources'] }],
    ['hooks/useTagColors.js', { must: ['tag_labels'] }],
    ['hooks/useAppFocus.js', { mustBracket: ['FOCUS_PREF_KEY'] }],
    ['pages/watchlist/watchlistTemplates.js', { mustBracket: ['WATCHLIST_TEMPLATES_KEY'] }],
    // (Alerts v2, 2026-12-28) components/AlertBell.jsx left this list: the ring moved to the center alert
    // (alerts2/AlertPopHost), so the bell reads no preference at all.
    ['components/Layout.jsx', { must: ['theme'] }],
    ['hub/useHubSettings.js', { mustBracket: ['JOYSTICK_HUB_PREF_KEY'] }],
  ].map(([file, rest]) => ({ file, list: 'PREF_KEYS', ident: 'prefs', ...rest })),
]

// KC3: NO READER ON /charts IS UNKEYED
/** Every call of the hook in `text` (comments stripped) that names no `keys`. */
const unkeyedCalls = (text) => (stripComments(text).match(/usePreferences\([^)]*\)/g) || []).filter((c) => !/\bkeys\b/.test(c))
const walk = (dir) => readdirSync(path.join(SRC, dir)).flatMap((n) => {
  const rel = `${dir}/${n}`
  if (statSync(path.join(SRC, rel)).isDirectory()) return n === '__tests__' ? [] : walk(rel)
  return /\.(js|jsx)$/.test(n) && !/\.test\./.test(n) ? [rel] : []
})
/** The board itself: it reads most of the preferences (its own two saves included: a separate change). */
const UNKEYED_ALLOWED = new Set(['pages/charts/ChartsWorkspace.jsx'])
/** ...and what the board mounts from outside those two folders. */
const SHARED_ON_CHARTS = ['hooks/usePlacedTheme.js', 'hooks/useSavedColors.js', 'hooks/useMyTickers.js', 'hooks/useTagColors.js',
  'hooks/useAppFocus.js', 'hooks/useChartIndicatorBus.js', 'pages/watchlist/watchlistTemplates.js', 'components/AlertBell.jsx', 'components/Layout.jsx', 'hub/useHubSettings.js']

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

  it('KC1e breadthCaptureSettings reads nothing of prefs but the breadth widget key (the key BreadthWidget lists for it)', () => {
    const r = census(read('pages/charts/widgets/captures/breadthCapture.js'), 'prefs', {})
    expect([...r.dotted]).toEqual([])
    expect([...new Set(r.bracket)]).toEqual(['BREADTH_WIDGET_SETTINGS_KEY'])
  })

  it('KC3 no reader of the preferences on /charts is unkeyed (the board itself excepted)', () => {
    const files = [...walk('pages/charts'), ...walk('components/chart'), ...SHARED_ON_CHARTS]
    expect(files.length, 'NON-VACUITY: the walk found the folders').toBeGreaterThan(200)
    const readers = files.filter((f) => /usePreferences\(/.test(stripComments(read(f))))
    expect(readers.length, 'NON-VACUITY: the walk found the readers').toBeGreaterThan(30)
    expect(readers.filter((f) => unkeyedCalls(read(f)).length && !UNKEYED_ALLOWED.has(f))).toEqual([])
    // CONTROL: the matcher sees a real unkeyed call (the board), each argument shape, and no commented one
    expect(unkeyedCalls(read('pages/charts/ChartsWorkspace.jsx')).length).toBeGreaterThan(0)
    expect(unkeyedCalls('const a = usePreferences()\nconst b = usePreferences(enabled)\nconst c = usePreferences(true, { keys: K })\n  // usePreferences()'))
      .toEqual(['usePreferences()', 'usePreferences(enabled)'])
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
