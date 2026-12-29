// (2026-12-28, the review of #6671, finding 6) WHO WRITES A GROUP'S SYMBOL, AND FROM WHERE. The Charts page's setGroupSym
// asks its charts to swap, and (pages/charts/freshenPress.js) to freshen a stale hidden layer first. The freshen renders
// with flushSync, which React does not honour inside a render or a commit: a write made from an EFFECT would pay for a
// hidden render that proves nothing, count a lost freshen and stop every freshen on the page for 20 s.
// The review asked: is the deep link the only write made from an effect? IT WAS NOT. The alert link
// (AlertSpotlightCard: `/charts?alert=<id>`, the alert names the symbol) wrote it from an effect, unmarked. Now:
//   C1 freshenForWrite: never for a write that says it comes from an effect, and never unless the member pressed a key,
//      a pointer or typed within FRESHEN_PRESS_WINDOW_MS (the rule that needs no caller to remember anything)
//   C2 THE HOSTS: the swap is asked for in one place, components/chart/pressGroup.js (out of the Charts page's setGroupSym), and the
//      Charts page is the only caller of it: with its freshen, asked through freshenForWrite. Every other host that starts a
//      group switch (the breadth drill, and through it the screener) asks for neither. ⛔ pressGroup swaps for whoever calls it, so a
//      new caller is listed here by name, with what it says about the freshen
//   C3 EVERY DIRECT CALL of setGroupSym in the source tree, file by file and call by call: on the Charts page each is in
//      a callback or a handler, or it is in an effect body AND says `fromEffect: true`. A new call, or a new file, fails
//      this test: classify it (the classifier below reads the enclosing hook off the indentation)
//   C4 the classifier itself: an effect body, a callback inside an effect, a one-line effect, a JSX handler
// ⚠️ WHAT THIS DOES NOT PROVE: a write that reaches setGroupSym through another name (WorkspaceContext `publish`,
// ChartsSymContext `setSym`, a prop) from an effect. Those are covered at run time by C1's press window, not here.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { freshenForWrite, FRESHEN_PRESS_WINDOW_MS } from './freshenPress'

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
const CALL = /(?<![A-Za-z0-9_$])(?:[A-Za-z0-9_$]+\.)?setGroupSym\(/g
/** Every call of setGroupSym in `code`: [{ line, where, marked }] */
function callsIn(code) {
  const lines = code.split('\n')
  const out = []
  lines.forEach((l, i) => { for (const m of l.matchAll(CALL)) out.push({ line: i + 1, where: classify(lines, i, m.index), marked: l.includes('fromEffect: true') }) })
  return out
}

// ── the hosts that are NOT the Charts page: each has a setGroupSym of its own that never asks for the swap (C2), so
// nothing it writes can freshen. Their calls are counted, so a call added to one is seen.
const OTHER_HOSTS = Object.freeze({
  'pages/breadth/drill/BreadthDrillModal.jsx': { n: 2, host: 'the breadth drill (drillWorkspace: a group switch with no swap)' },
  'pages/journal-2-0/board/JournalChart.jsx': { n: 2, host: 'the journal board (its own group store)' },
  'pages/screener/focus/ScreenerChartWidget.jsx': { n: 1, host: 'the screener focus grid' },
  'pages/screener/workspace/ResultsWidget.jsx': { n: 3, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/ScreenerWorkspace.jsx': { n: 2, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/analysis/useList.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/options/useOptions.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/screener/workspace/useKeptSymbols.js': { n: 1, host: 'the screener workspace (drillWorkspace)' },
  'pages/terminal/TerminalShell.jsx': { n: 3, host: 'the Terminal (its own setGroupSym: a plain store write)' },
  'pages/terminal/terminalAgentHost.js': { n: 2, host: 'the Terminal (the agent host)' },
})
// ── THE CHARTS PAGE (ChartsWorkspace's WorkspaceContext): where each call runs, in file order
const CHARTS_PAGE = Object.freeze({
  'pages/charts/ChartsWorkspace.jsx': ['effect', 'callback', 'callback'],   // the deep link (marked); a widget added unlinked; the remote-focus button
  'pages/charts/AlertSpotlightCard.jsx': ['effect'],                          // the alert link (marked)
  'pages/charts/ChartsSymContext.jsx': ['callback'],                          // `setSym`, handed to the list
  'pages/charts/WorkspaceContext.jsx': ['callback', 'callback'],              // `publish` (useOwnLinkedSym, its live twin)
  'pages/charts/mobile/MobileChartsApp.jsx': ['callback', 'callback', 'callback', 'callback', 'callback', 'callback'],
  'pages/charts/widgets/AiSearchWidget.jsx': ['callback'],
  'pages/charts/widgets/AlertsWidget.jsx': ['callback'],
  'pages/charts/widgets/CalendarWidget.jsx': ['callback'],
  'pages/charts/widgets/ChartWidget.jsx': ['callback'],
  'pages/charts/widgets/FundamentalsWidget.jsx': ['callback'],
  'pages/charts/widgets/OptionsFlowWidget.jsx': ['callback'],
})

describe('who writes a group symbol', () => {
  it('C1 freshenForWrite: never from an effect, and only for a write the member pressed for', () => {
    const now = 1_000_000
    expect(FRESHEN_PRESS_WINDOW_MS).toBe(1000)
    expect(freshenForWrite({ fromEffect: false, lastInput: now - 100, now }), 'a click (its pointerdown 100 ms ago)').toBe(true)
    expect(freshenForWrite({ fromEffect: false, lastInput: now, now }), 'a key, in its own task').toBe(true)
    expect(freshenForWrite({ fromEffect: false, lastInput: now - FRESHEN_PRESS_WINDOW_MS, now })).toBe(true)
    expect(freshenForWrite({ fromEffect: false, lastInput: now - FRESHEN_PRESS_WINDOW_MS - 1, now }), 'a write nobody pressed for freshened').toBe(false)
    expect(freshenForWrite({ fromEffect: false, lastInput: -Infinity, now }), 'no press on this page yet (a link, a restore at load)').toBe(false)
    expect(freshenForWrite({ fromEffect: true, lastInput: now, now }), 'a write that says it comes from an effect freshened').toBe(false)
    expect(freshenForWrite({ lastInput: now - 5, now })).toBe(true)
    expect(freshenForWrite({ fromEffect: 'yes', lastInput: now - 5, now }), 'only the literal true is the word').toBe(true)
    expect(freshenForWrite({ lastInput: now + 50, now }), 'a clock that ran backwards').toBe(false)
    expect(freshenForWrite({ lastInput: NaN, now })).toBe(false)
    expect(freshenForWrite()).toBe(false)
  })

  const all = sources()
  const read = (rel) => stripComments(readFileSync(path.join(SRC, rel), 'utf8'))

  it('C2 the hosts: only pressGroup asks for the swap, only the Charts page calls it, and it asks the freshen through freshenForWrite', () => {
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
      'components/chart/pressGroup.js': { n: 1, swap: 1 },
    })
    const callers = {}
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('pressGroup(')) continue
      const n = stripComments(text).split(/(?<!function )\bpressGroup\(/).length - 1
      if (n) callers[rel] = n
    }
    expect(callers, 'another host presses a group: say here what it tells the freshen, and list its setGroupSym calls as the Charts page has them').toEqual({ 'pages/charts/ChartsWorkspace.jsx': 1 })
    expect(read('components/chart/pressGroup.js').includes('beginGroupSwitch(scope, chartGroupKey(color), sym, { swap: true, ...how })'), 'pressGroup no longer hands on what its caller says of the press').toBe(true)
    const ws = read('pages/charts/ChartsWorkspace.jsx')
    expect(ws.includes('pressGroup(groupsAhead, groupSymsStore, color, sym, write, { repeat, onDecided, freshen: freshenForWrite({ fromEffect, lastInput: lastBoardInput(), now: Date.now() }) })'), 'the Charts page no longer asks freshenForWrite').toBe(true)
    expect(ws.includes('const lastBoardInput = () => Math.max(lastPress(PRESS), lastPress(PRESS_OR_TYPE))'), 'the press clock the window is read on changed').toBe(true)
  })

  it('C3 every direct call: on the Charts page a callback, or an effect that says so', () => {
    const found = {}
    for (const { rel, full } of all) {
      const text = readFileSync(full, 'utf8')
      if (!text.includes('setGroupSym(')) continue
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
    expect(read('pages/charts/AlertSpotlightCard.jsx').includes("setGroupSym('A', sym, { fromEffect: true })")).toBe(true)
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
  })
})
