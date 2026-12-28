// (2026-12-28, the two reviews of #6671) WHO WRITES A GROUP'S SYMBOL, AND WHICH WRITES ARE PRESSES. The Charts page's
// setGroupSym asks its charts to swap, and to freshen a stale hidden layer first. The freshen renders with flushSync,
// which React does not honour inside a render or a commit: a write made from an EFFECT would pay for a hidden render that
// proves nothing, count a lost freshen and stop every freshen on the page for 20 s.
// The first review asked whether the deep link was the only write made from an effect. It was not (the alert link). The
// rule since the second review (pages/charts/freshenPress.js): a write freshens ONLY when it carries `{ byPress: <kind> }`,
// handed down by the press's own handler. A writer that says nothing cannot freshen, by whatever name it reaches
// setGroupSym (the list's `setSym` / `publish`, a prop) and whenever it runs.
//   C1 pressKindOf: one of the four kinds, said by the caller; nothing, anything else, or `fromEffect`: no press
//   C2 THE HOSTS: only the Charts page asks for the swap (and so for the freshen), and it asks the freshen of pressKindOf
//   C3 EVERY DIRECT CALL of setGroupSym in the source tree, optional calls included, file by file and call by call: on
//      the Charts page each is in a callback, or it is in an effect body AND says `fromEffect: true`
//   C4 the classifier itself: an effect body, a callback inside an effect, a one-line effect, a JSX handler, an optional call
//   C5 EVERY PLACE THAT SAYS `byPress`, whatever function it calls: listed here with its kind, and each one sits in a
//      callback, never in an effect body. This is what covers the indirect writers: `publish` and `setSym` hand a
//      caller's word on untouched (pinned), so the only way through them to a freshen is a line this test lists
//   C6 (the review of #6688) NEVER IN A FUNNEL. C5 proves where the word is WRITTEN, not who CALLS the function it is
//      written in: ChartWidget's ticker funnel said `typed` for every change, and one of its callers is an effect (a
//      shared link's chart state). The word is said in the press's own handler: an inline handler on the element, or a
//      named function whose EVERY reference in its file is listed here (and, where the function is handed to a child
//      as a prop, the child's calls of it). A new caller of such a function fails this test
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pressKindOf, PRESS_KINDS } from './freshenPress'

const SRC = path.resolve(import.meta.dirname, '..', '..')
// (comments out, the line count kept: a call's line number is the file's)
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, '')).replace(/(^|[^:])\/\/.*$/gm, '$1')
const isTest = (rel) => /\.test\.|(^|\/)__tests__\/|(^|\/)__fixtures__\/|(^|\/)testing\/|test-setup|test-read-capture/.test(rel)
function sources(dir = SRC, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') sources(full, out); continue }
    if (!/\.(js|jsx|mjs|ts|tsx)$/.test(e.name)) continue
    const rel = path.relative(SRC, full).split(path.sep).join('/')
    if (!isTest(rel)) out.push({ rel, full })
  }
  return out
}
const EFFECT = /\buse(?:Layout)?Effect\(/
const FN = /=>|\bfunction\b/
const indentOf = (l) => l.length - l.trimStart().length
/** Where the call at `lines[i]`, column `col`, runs: 'effect' (an effect's own body), 'callback' (a function or handler,
 *  wherever it is defined) or 'top'. The enclosing hook is the nearest line above with less indentation that opens one. */
function classify(lines, i, col) {
  const line = lines[i]
  if (EFFECT.test(line)) return 'effect'
  if (line.slice(0, col).includes('=>')) return 'callback'
  let ind = indentOf(line)
  for (let k = i - 1; k >= 0; k--) {
    const l = lines[k]
    if (!l.trim()) continue
    const d = indentOf(l)
    if (d >= ind) continue
    if (EFFECT.test(l)) return 'effect'
    if (FN.test(l)) return 'callback'
    ind = d
  }
  return 'top'
}
// (an optional call, `r.setGroupSym?.(…)`, is a call: the second review found one the first pattern did not see)
const CALL = /(?<![A-Za-z0-9_$])(?:[A-Za-z0-9_$]+\.)?setGroupSym(?:\?\.)?\(/g
const BY_PRESS = /\bbyPress:\s*'([a-z]+)'/g
/** Every match of `re` in `code`: [{ line, where, marked }] and, with a group in `re`, `kind` */
function sitesIn(code, re, withKind = false) {
  const lines = code.split('\n')
  const out = []
  lines.forEach((l, i) => {
    for (const m of l.matchAll(re)) {
      const site = { line: i + 1, where: classify(lines, i, m.index), marked: l.includes('fromEffect: true') }
      if (withKind) site.kind = m[1] ?? null
      out.push(site)
    }
  })
  return out
}
const callsIn = (code) => sitesIn(code, CALL)
const NAMED = /(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)\s*(?:=|\()/
/** The function the code at `lines[i]`, column `col`, is written in: 'inline' (a handler written on the element itself:
 *  `onClick={() => …}`), or the name of the nearest enclosing named function (read off the indentation, as `classify`). */
function writtenIn(lines, i, col) {
  const before = lines[i].slice(0, col)
  if (/\bon[A-Z][A-Za-z]*=\{/.test(before) && before.includes('=>')) return 'inline'
  let ind = indentOf(lines[i])
  for (let k = i - 1; k >= 0; k--) {
    const l = lines[k]
    if (!l.trim()) continue
    const d = indentOf(l)
    if (d >= ind) continue
    const m = NAMED.exec(l)
    if (m) return m[1]
    ind = d
  }
  return null
}
/** Every line of `code` that names `name` (a whole word, never a property of something else), trimmed. */
const refsOf = (code, name) => code.split('\n').filter((l) => new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(l)).map((l) => l.trim())

// ── the hosts that are NOT the Charts page: each has a setGroupSym of its own that never asks for the swap (C2), so
// nothing it writes can freshen. Their calls are counted, so a call added to one is seen.
const OTHER_HOSTS = Object.freeze({
  'pages/breadth/drill/BreadthDrillList.jsx': { n: 2, host: 'the breadth drill (drillWorkspace: a group switch with no swap)' },
  'pages/breadth/drill/BreadthDrillModal.jsx': { n: 2, host: 'the breadth drill (drillWorkspace: a group switch with no swap)' },
  'pages/journal-2-0/board/JournalChart.jsx': { n: 2, host: 'the journal board (its own group store)' },
  'pages/screener/focus/ScreenerChartWidget.jsx': { n: 1, host: 'the screener focus grid' },
  'pages/screener/workspace/ResultsWidget.jsx': { n: 3, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/ScreenerWorkspace.jsx': { n: 2, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/analysis/useList.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/options/useOptions.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/useKeptSymbols.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/terminal/TerminalShell.jsx': { n: 3, host: 'the Terminal (its own setGroupSym: a plain store write)' },
  'pages/terminal/terminalAgentHost.js': { n: 3, host: 'the Terminal (the agent host)' },
})
// ── THE CHARTS PAGE (ChartsWorkspace's WorkspaceContext): where each call runs, in file order
const CHARTS_PAGE = Object.freeze({
  'pages/charts/ChartsWorkspace.jsx': ['effect', 'callback', 'callback'],   // the deep link (marked); a widget added unlinked; the remote-focus button
  'pages/charts/AlertSpotlightCard.jsx': ['effect'],                          // the alert link (marked)
  'pages/charts/ChartsSymContext.jsx': ['callback'],                          // `setSym`, handed to the list
  'pages/charts/WorkspaceContext.jsx': ['callback', 'callback'],              // `publish` (useOwnLinkedSym, its live twin)
  'pages/charts/listSymTracker.js': ['callback'],                             // `setSym` of the result lists (useListSymStore)
  'pages/charts/mobile/MobileChartsApp.jsx': ['callback', 'callback', 'callback', 'callback', 'callback', 'callback'],
  'pages/charts/widgets/AiSearchWidget.jsx': ['callback'],
  'pages/charts/widgets/AlertsWidget.jsx': ['callback'],
  'pages/charts/widgets/CalendarWidget.jsx': ['callback'],
  'pages/charts/widgets/ChartWidget.jsx': ['callback', 'callback', 'callback'],   // the Agent's state patch (an optional call); the ticker funnel (it says nothing, or hands a caller's word on)
  'pages/charts/widgets/FundamentalsWidget.jsx': ['callback'],
  'pages/charts/widgets/HistoryScanResults.jsx': ['callback'],
  'pages/charts/widgets/NewHighsLowsWidget.jsx': ['callback'],
  'pages/charts/widgets/OptionsFlowWidget.jsx': ['callback'],
  'pages/charts/widgets/ProfileWidget.jsx': ['callback', 'callback'],
  'pages/charts/widgets/ScatterWidget.jsx': ['callback'],
  'pages/charts/widgets/TradeExchangeNewsWidget.jsx': ['callback'],
  'pages/charts/widgets/VolumeScanWidget.jsx': ['callback'],
})

describe('who writes a group symbol', () => {
  it('C1 pressKindOf: the kind the caller says, and nothing else', () => {
    expect([...PRESS_KINDS]).toEqual(['click', 'arrow', 'typed', 'button'])
    for (const k of PRESS_KINDS) expect(pressKindOf({ byPress: k })).toBe(k)
    expect(pressKindOf({ byPress: 'click', fromEffect: true }), 'a write that says it comes from an effect freshened').toBe(null)
    expect(pressKindOf({ byPress: 'click', fromEffect: false })).toBe('click')
    for (const no of [undefined, null, {}, { byPress: true }, { byPress: 'tf' }, { byPress: 'Click' }, { byPress: '' }, { press: 'click' }, 'click', 1, [], { fromEffect: true }]) {
      expect(pressKindOf(no), `a write that does not say it is a press freshened: ${JSON.stringify(no)}`).toBe(null)
    }
  })

  const all = sources()
  const read = (rel) => stripComments(readFileSync(path.join(SRC, rel), 'utf8'))

  it('C2 the hosts: only the Charts page asks for the swap, and it freshens only for a write that says it is a press', () => {
    expect(all.length, 'NON-VACUITY: the scan read the tree').toBeGreaterThan(1000)
    const hosts = {}
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('beginGroupSwitch(')) continue
      const code = stripComments(text)
      const n = code.split('beginGroupSwitch(').length - 1
      if (n) hosts[rel] = { n, swap: code.split('swap: true').length - 1 }
    }
    expect(hosts, 'another host starts a group switch, or asks for the swap: its writes can freshen now. List its setGroupSym calls in this file as the Charts page has them').toEqual({
      'hooks/handoffGroups.js': { n: 1, swap: 0 },                       // the definition
      'pages/breadth/drill/drillWorkspace.js': { n: 1, swap: 0 },
      'pages/charts/ChartsWorkspace.jsx': { n: 1, swap: 1 },
    })
    const ws = read('pages/charts/ChartsWorkspace.jsx')
    expect(ws.includes('const press = pressKindOf(opts)'), 'the Charts page no longer asks what press a write is').toBe(true)
    expect(ws.includes('{ swap: true, freshen: press != null, press }'), 'the Charts page freshens for a write that does not say it is a press').toBe(true)
  })

  it('C3 every direct call: on the Charts page a callback, or an effect that says so', () => {
    const found = {}
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('setGroupSym')) continue   // (the name alone: an optional call has no `setGroupSym(` in it)
      const calls = callsIn(stripComments(text))
      if (calls.length) found[rel] = calls
    }
    const WHY = 'a call of setGroupSym was added, removed or moved. On the Charts page a write from an effect body must say { fromEffect: true } (it cannot freshen: React does not flush inside a commit); list the call here'
    expect(Object.keys(found).sort(), WHY).toEqual([...Object.keys(OTHER_HOSTS), ...Object.keys(CHARTS_PAGE)].sort())
    for (const [rel, want] of Object.entries(OTHER_HOSTS)) expect(found[rel].length, `${rel} (${want.host}): ${WHY}`).toBe(want.n)
    for (const [rel, want] of Object.entries(CHARTS_PAGE)) {
      expect(found[rel].map((c) => c.where), `${rel}: ${WHY}`).toEqual(want)
      for (const c of found[rel]) {
        if (c.where === 'effect') expect(c.marked, `${rel}:${c.line} writes the group symbol from an effect and does not say so`).toBe(true)
        else expect(c.marked, `${rel}:${c.line} says it writes from an effect and is a callback: it would never freshen`).toBe(false)
      }
    }
    // the two effect writes, as written
    expect(read('pages/charts/ChartsWorkspace.jsx').includes("if (link.symbol) setGroupSym('A', link.symbol, { fromEffect: true })")).toBe(true)
    expect(read('pages/charts/AlertSpotlightCard.jsx').includes("setGroupSym('A', info.sym, { fromEffect: true })")).toBe(true)
  })

  it('C4 the classifier: an effect body, a callback inside an effect, a one-line effect, a JSX handler, a plain callback', () => {
    const where = (code) => callsIn(code).map((c) => c.where)
    expect(where("  useEffect(() => {\n    if (a) {\n      setGroupSym('A', s)\n    }\n  }, [a])")).toEqual(['effect'])
    expect(where("  useLayoutEffect(() => {\n    setGroupSym('A', s)\n  }, [])")).toEqual(['effect'])
    expect(where("  useEffect(() => { if (s) setGroupSym(G, s) }, [s])")).toEqual(['effect'])
    expect(where("  useEffect(() => {\n    const on = (e) => {\n      setGroupSym('A', e.detail)\n    }\n    window.addEventListener('x', on)\n  }, [])"), 'a listener an effect registers is a handler').toEqual(['callback'])
    expect(where("  const go = useCallback((s) => {\n    if (s && setGroupSym) setGroupSym(color, s)\n  }, [color])")).toEqual(['callback'])
    expect(where("      <Row onPick={(t) => { setGroupSym(color, t) }} />")).toEqual(['callback'])
    expect(where("  function pick(t) {\n    for (const c of cs) {\n      ws.setGroupSym(c, t)\n    }\n  }")).toEqual(['callback'])
    expect(callsIn("  useEffect(() => {\n    setGroupSym('A', s, { fromEffect: true })\n  }, [s])")[0]).toEqual({ line: 2, where: 'effect', marked: true })
    expect(where(stripComments("  // setGroupSym('A', s)\n  const x = resetGroupSym(1)")), 'a comment or another name is no call').toEqual([])
    expect(where("  const patch = (r) => {\n    if (patch.symbol) r.setGroupSym?.(r.activeColor, patch.symbol)\n  }"), 'an optional call is a call').toEqual(['callback'])
    expect(where("  useEffect(() => {\n    ws.setGroupSym?.('A', s)\n  }, [s])")).toEqual(['effect'])
  })

  // ── the presses: every source line that says `byPress`, with its kind, in file order
  const PRESS_SITES = Object.freeze({
    'pages/Watchlists.jsx': ['arrow', 'click'],                 // the shared list: the arrow keys' step, a row's click
    'components/chart/pane/ChartPane.jsx': ['typed'],           // the chart header's search box: its own selection
    'pages/charts/ChartsWorkspace.jsx': ['button'],             // the remote-focus button
    // THE BOARD'S OWN WIDGETS (2026-12-28): each write traced to what calls it. Every one is a member's click or key on
    // a row; none comes from an effect, a selection restore, a timer or a sync. The word is said on the element.
    'pages/ThemeTrackerPage.jsx': ['click', 'arrow'],                    // the themes list: a name's click, the arrow keys' step
    'pages/charts/widgets/NewHighsLowsWidget.jsx': ['click'],            // a row button
    'pages/charts/widgets/VolumeScanWidget.jsx': ['click'],              // a row button
    'pages/charts/widgets/ScatterWidget.jsx': ['click'],                 // the plot's own click on a point
    'pages/charts/widgets/TradeExchangeNewsParts.jsx': ['click'],        // a ticker in a headline
    'pages/charts/widgets/TradeExchangeNewsSaved.jsx': ['click'],        // a ticker in a saved headline
    'pages/charts/widgets/AlertsWidget.jsx': ['click', 'click'],         // a row; its pencil
    'pages/charts/widgets/CalendarWidget.jsx': ['click', 'arrow'],       // a row; the list's up / down keys
    'pages/charts/widgets/AiSearchWidget.jsx': ['click', 'click', 'click'],   // a ticker button in an answer (three renderers)
    'pages/charts/widgets/OptionsFlowWidget.jsx': ['click', 'click'],    // a row (two tables)
    'pages/charts/widgets/FundamentalsWidget.jsx': ['typed'],            // the widget's own search box: its selection
    'pages/charts/widgets/ProfileWidget.jsx': ['click', 'click'],        // the peer chips (two lists)
  })
  // STILL SILENT, on purpose: ChartWidget's state patch (the Agent's: no member pressed), the list's `select` API, the
  // chart's leverage pick, ratio flip, dock pick and Chart IQ pick (they reach the ticker funnel and say nothing), the
  // phone layout (pages/charts/mobile/MobileChartsApp.jsx: not traced), the deep link and the alert link (effects).
  it('C5 every place that says byPress is listed, names a known kind and sits in a callback; the hand-offs pass it on untouched', () => {
    const found = {}
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('byPress')) continue
      const sites = sitesIn(stripComments(text), BY_PRESS, true)
      if (sites.length) found[rel] = sites
    }
    const WHY = 'a write says it is a press somewhere new, or no longer does. Only a press handler may say so (a freshen renders synchronously: inside an effect it costs a hidden render, a lost freshen and a 20 s stop); list it here'
    expect(Object.fromEntries(Object.entries(found).map(([rel, v]) => [rel, v.map((c) => c.kind)])), WHY).toEqual(PRESS_SITES)
    for (const [rel, sites] of Object.entries(found)) {
      for (const c of sites) {
        expect(PRESS_KINDS, `${rel}:${c.line}`).toContain(c.kind)
        expect(c.where, `${rel}:${c.line} says a write is a press from inside an effect body`).toBe('callback')
        expect(c.marked, `${rel}:${c.line} says both`).toBe(false)
      }
    }
    // (every mention of the word in code is one of those: nobody builds it another way)
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('byPress') || rel === 'pages/charts/freshenPress.js') continue
      const code = stripComments(text)
      expect(code.split('byPress').length - 1, `${rel} names byPress in a way this test does not read`).toBe((found[rel] || []).length)
    }
    // THE INDIRECT WRITERS hand a caller's word on as it is, and add none of their own
    const wc = read('pages/charts/WorkspaceContext.jsx')
    expect(wc.includes('const publish = useCallback((s, opts) => { setOwn(s); setGroupSym(color, s, opts) }, [color, setGroupSym])'), 'useOwnLinkedSym publish').toBe(true)
    expect(wc.includes('const publish = useCallback((s, opts) => { if (live) live.own(s); setGroupSym(color, s, opts) }, [live, color, setGroupSym])'), 'useListLinkedSym publish').toBe(true)
    expect(read('pages/charts/ChartsSymContext.jsx').includes("setSym: (s, opts) => workspace.setGroupSym('A', s, opts),"), 'useChartsSym setSym').toBe(true)
    expect(read('pages/charts/listSymTracker.js').includes('const setSym = useCallback((s, opts) => { if (!color) return; if (tracker) tracker.own(s); setGroupSym?.(color, s, opts) }, [color, tracker, setGroupSym])'), 'useListSymStore setSym (the result lists)').toBe(true)
    // ...and the watchlist widget hands that publisher to the shared list as its setSym, unwrapped. (The themes widget
    // hosts the theme tracker, not the shared list: its own two writes are its own business, see PRESS_SITES.)
    expect(read('pages/charts/widgets/WatchlistWidget.jsx').includes('const [listSym, setSym] = useListLinkedSym(color, setGroupSym)')).toBe(true)
    // the chart's two ticker FUNNELS hand a caller's word on and say none of their own (C6)
    expect(read('components/chart/pane/ChartPane.jsx').includes('else onSymbolChange?.(s, opts)'), 'ChartPane handleSymbolChange').toBe(true)
    expect(read('pages/charts/widgets/ChartWidget.jsx').includes('else setGroupSym(activeColor, s, opts)'), 'ChartWidget handleSymbolChange').toBe(true)
    // the presses, as written
    const wl = read('pages/Watchlists.jsx')
    expect(wl.includes("setHubSym(nextSym, { byPress: 'arrow' })")).toBe(true)
    expect(wl.includes("rowStateRef.current.setHubSym(sym, { byPress: 'click' })")).toBe(true)
    expect(read('components/chart/pane/ChartPane.jsx').includes("try { handleSymbolChange(s, { byPress: 'typed' }) } finally { hintSwitchTrigger(-1) }")).toBe(true)
    expect(read('pages/charts/ChartsWorkspace.jsx').includes("setGroupSym('A', remoteFocus.sym, { byPress: 'button' })")).toBe(true)
  })

  // ── C6: where each word is written, and EVERY reference to that function in its file (each entry: a fragment the
  // reference line must hold, in file order). `then`: further names whose references are pinned the same way (the
  // function is handed on under another name, or to a child component as a prop).
  const PRESS_HANDLERS = Object.freeze({
    'pages/Watchlists.jsx': [
      { kind: 'arrow', via: 'handleKeyDown', why: 'the window keydown listener of the list, registered by one effect; nothing else calls it',
        refs: ['const handleKeyDown = useCallback((e) => {', "window.addEventListener('keydown', handleKeyDown)", "window.removeEventListener('keydown', handleKeyDown)", '}, [handleKeyDown])'] },
      { kind: 'click', via: 'onRowSelect', why: 'handed to the rows as onSelect; a row calls it from activateRow alone: its onClick and its Enter / Space',
        refs: ['const onRowSelect = useCallback((sym) => {', 'onSelect={onRowSelect}', 'onSelect={onRowSelect}'],
        then: { activateRow: ['const activateRow = () => (isGroup ? onToggleGroup?.(sym) : onSelect(sym))', 'onClick={activateRow}', 'activateRow()'] },
        calls: { 'onSelect(': 1 } },
    ],
    'components/chart/pane/ChartPane.jsx': [
      { kind: 'typed', via: 'handleSearchedSymbol', why: 'handed to the header search box alone, which calls it from its one selection (Enter on the typed text, or a result picked)',
        refs: ['const handleSearchedSymbol = useCallback((s) => {', 'onSymbolChange={onSymbolChange ? handleSearchedSymbol : null}'],
        child: { file: 'components/chart/SymbolSearch.jsx', calls: { 'onSymbolChange(': 1 }, line: 'if (clean && clean !== sym) { typedSelectedRef.current = true; onSymbolChange(clean) }' } },
    ],
    'pages/charts/ChartsWorkspace.jsx': [
      { kind: 'button', via: 'switchToRemoteFocus', why: 'bound to one button, the remote-focus chip',
        refs: ['const switchToRemoteFocus = useCallback(() => {', 'data-testid="remote-focus-switch" onClick={switchToRemoteFocus}>'] },
    ],
    'pages/ThemeTrackerPage.jsx': [
      { kind: 'click', via: 'handleSelect', why: 'handed to the theme groups as onSelectSym, which they call from two onClick handlers (the index row, a holding row)',
        refs: ['function handleSelect(sym, name, themeTicker) {', 'onSelectSym={handleSelect}'],
        then: { onSelectSym: ['function ThemeGroup({', 'onClick={() => onSelectSym(indexSym,', 'onClick={() => onSelectSym(h.sym, h.name, theme.ticker)}', 'onSelectSym={handleSelect}'] } },
      { kind: 'arrow', via: 'handleKeyDown', why: 'the window keydown listener of the list, registered by one effect',
        refs: ['const handleKeyDown = useCallback((e) => {', "window.addEventListener('keydown', handleKeyDown)", "window.removeEventListener('keydown', handleKeyDown)", '}, [handleKeyDown])'] },
    ],
    'pages/charts/widgets/NewHighsLowsWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a row button onClick' }],
    'pages/charts/widgets/VolumeScanWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a row button onClick' }],
    'pages/charts/widgets/ScatterWidget.jsx': [
      { kind: 'click', via: 'onPoint', why: 'the plot library click on a point: bound once, as an event of the plot (an inline object there would rebind it every render)',
        refs: ['const onPoint = useCallback((p) => {', 'onEvents={{ click: onPoint }} />'] },
    ],
    'pages/charts/widgets/TradeExchangeNewsParts.jsx': [{ kind: 'click', via: 'inline', why: 'a ticker onClick in a headline' }],
    'pages/charts/widgets/TradeExchangeNewsSaved.jsx': [{ kind: 'click', via: 'inline', why: 'a ticker onClick in a saved headline' }],
    'pages/charts/widgets/AlertsWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a row onClick' }, { kind: 'click', via: 'inline', why: 'the pencil onClick' }],
    'pages/charts/widgets/CalendarWidget.jsx': [
      { kind: 'click', via: 'inline', why: 'a row onClick' },
      { kind: 'arrow', via: 'onListKeyDown', why: 'the list element onKeyDown (handed down as a prop of the same name)',
        refs: ['const onListKeyDown = useCallback((e) => {', 'onListKeyDown={onListKeyDown}', 'onKeyDown={onListKeyDown}>'] },
    ],
    'pages/charts/widgets/AiSearchWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a sparkline ticker onClick' }, { kind: 'click', via: 'inline', why: 'a ticker button onClick' }, { kind: 'click', via: 'inline', why: 'a ticker button onClick' }],
    'pages/charts/widgets/OptionsFlowWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a row onClick' }, { kind: 'click', via: 'inline', why: 'a row onClick' }],
    'pages/charts/widgets/FundamentalsWidget.jsx': [{ kind: 'typed', via: 'inline', why: 'the search box onSymbolChange: SymbolSearch calls it from its one selection (pinned with ChartPane, above)' }],
    'pages/charts/widgets/ProfileWidget.jsx': [{ kind: 'click', via: 'inline', why: 'a peer chip onClick' }, { kind: 'click', via: 'inline', why: 'a peer chip onClick' }],
  })
  // the widgets' own writers hand the element's word on and say none of their own (each as written)
  const WIDGET_HAND_OFFS = Object.freeze([
    ['pages/charts/widgets/NewHighsLowsWidget.jsx', 'if (color && sym) setGroupSym?.(color, sym, opts)'],
    ['pages/charts/widgets/VolumeScanWidget.jsx', 'if (color && sym) setGroupSym?.(color, sym, opts)'],
    ['pages/charts/widgets/TradeExchangeNewsWidget.jsx', 'const onSym = useCallback((sym, opts) => setGroupSym?.(color, sym, opts), [color, setGroupSym])'],
    ['pages/charts/widgets/AlertsWidget.jsx', 'if (sym && setGroupSym) setGroupSym(color, sym.toUpperCase(), opts)'],
    ['pages/charts/widgets/AlertsWidget.jsx', 'goToSym(a.sym, opts)'],
    ['pages/charts/widgets/CalendarWidget.jsx', 'const goToSym = useCallback((sym, opts) => { if (sym && setGroupSym) setGroupSym(color, sym.toUpperCase(), opts) }, [setGroupSym, color])'],
    ['pages/charts/widgets/CalendarWidget.jsx', 'const onRowSelect = useCallback((sym, opts) => { selectSym(sym, false, opts); listRef.current?.focus?.() }, [selectSym])'],
    ['pages/charts/widgets/CalendarWidget.jsx', 'goToSym(sym, opts)'],
    ['pages/charts/widgets/AiSearchWidget.jsx', 'if (color && setGroupSym) setGroupSym(color, tk, opts)'],
    ['pages/charts/widgets/OptionsFlowWidget.jsx', 'if (sym && setGroupSym) setGroupSym(color, sym.toUpperCase(), opts)'],
    ['pages/charts/widgets/HistoryScanResults.jsx', 'setGroupSym?.(c, s, opts)'],
    ['pages/charts/widgets/ThemesWidget.jsx', 'setSym: publishSym,'],
  ])
  it('C6 never in a funnel: each word is written in the press own handler, and every reference to that handler is listed', () => {
    expect(Object.fromEntries(Object.entries(PRESS_HANDLERS).map(([rel, v]) => [rel, v.map((h) => h.kind)])), 'C5 and C6 list the same sites').toEqual(PRESS_SITES)
    const WHY = 'A function that says a write is a press has another caller, or lost one. If the new caller is not the member pressing (an effect, a restore, a timer, a sync), the word must move out of the function into each press own handler: that is the funnel fault of #6688'
    for (const [rel, handlers] of Object.entries(PRESS_HANDLERS)) {
      const code = read(rel)
      const lines = code.split('\n')
      const sites = []
      lines.forEach((l, i) => { for (const m of l.matchAll(BY_PRESS)) sites.push(writtenIn(lines, i, m.index)) })
      expect(sites, `${rel}: a word is written in another function than listed`).toEqual(handlers.map((h) => h.via))
      for (const h of handlers) {
        const names = h.via === 'inline' ? {} : { [h.via]: h.refs, ...(h.then || {}) }
        for (const [name, want] of Object.entries(names)) {
          const got = refsOf(code, name)
          expect(got.length, `${rel}: ${name} (${h.why}) is referenced ${got.length} times, not ${want.length}:\n${got.join('\n')}\n${WHY}`).toBe(want.length)
          got.forEach((line, k) => expect(line.includes(want[k]), `${rel}: reference ${k + 1} of ${name} is not the one listed (${want[k]}): ${line}\n${WHY}`).toBe(true))
        }
        for (const [call, n] of Object.entries(h.calls || {})) expect(code.split(call).length - 1, `${rel}: ${call} is called ${code.split(call).length - 1} times. ${WHY}`).toBe(n)
        if (h.child) {
          const cc = read(h.child.file)
          for (const [call, n] of Object.entries(h.child.calls)) expect(cc.split(call).length - 1, `${h.child.file}: ${call} is called from another place. ${WHY}`).toBe(n)
          expect(cc.includes(h.child.line), `${h.child.file}: the one call moved`).toBe(true)
        }
      }
    }
    for (const [rel, line] of WIDGET_HAND_OFFS) expect(read(rel).includes(line), `${rel}: the writer no longer hands the word on as written (${line})`).toBe(true)
    // the classifier: an inline handler, a named one, a nested anonymous callback inside a named one
    const at = (code) => { const ls = code.split('\n'); const out = []; ls.forEach((l, i) => { for (const m of l.matchAll(BY_PRESS)) out.push(writtenIn(ls, i, m.index)) }); return out }
    expect(at("      <button onClick={() => set(c, t, { byPress: 'click' })}>x</button>")).toEqual(['inline'])
    expect(at("      <Row onPick={onPick ? () => onPick(e.sym, { byPress: 'click' }) : undefined} />")).toEqual(['inline'])
    expect(at("  const go = useCallback((s) => {\n    startTransition(() => {\n      set(s, { byPress: 'arrow' })\n    })\n  }, [])")).toEqual(['go'])
    expect(at("  function pick(s) {\n    if (s) {\n      set(s, { byPress: 'click' })\n    }\n  }")).toEqual(['pick'])
    expect(refsOf("const a = go\nx.go()\ngo(1)\nconst gone = 2", 'go')).toEqual(['const a = go', 'go(1)'])
  })
})
