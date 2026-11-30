// CAPABILITY REGRESSION · the UCT TERMINAL routing corpus (AUDIT #3108 (e), 2026-11-28). On the Terminal the page host is
// the Terminal's (routingNames → `names.terminal`), and the board's words (routing.TERMINAL_WORDS) bring the `workspace`
// group, where the terminal.* actions live. This file routes EVERY corpus phrasing whose needed actions are all offered on
// the Terminal (manifestFor surface 'terminal'), through the Terminal's host, with BOTH routings (v1 and NLM-1 v2), and
// holds two things:
//   1. no phrasing loses a needed action, and no needed group is cut by the per-request budget (on either routing);
//   2. `workspace` brought by the Terminal's board words for a phrasing that needs nothing in it ("needless": the words
//      selected it on the Terminal, and the same phrasing without the Terminal's names does not select it) is MEASURED
//      and capped at NEEDLESS_MAX. (`workspace` sent as the unrecognised-message FILL is not counted: that is the
//      fallback every page has, not the Terminal's words.)
// Measured 2026-11-28 over the 128 phrasings: TERMINAL_WORDS with open|put|run|load|show|sort|code|function: 16 needless on
// v1 and 16 on v2; narrowed (AUDIT #3108 (e)): 2 on each (the "my layout" undo phrasings: on the Terminal the layout IS the
// board). 0 lost and 0 cut by the budget before and after, on both routings.
import { describe, it, expect } from 'vitest'
import { registerCatalog, isDark } from './testing/registry'
import { corpus, phrasingsOf } from './testing/corpus'
import { routedNames } from './testing/route'
import { groupOfAction, routingNames, selectGroups } from '../../routing'
import { manifestFor } from '../../capabilities'
import { panelHost } from './testing/harness'
import { pinClock } from './testing/clock'

pinClock()

await registerCatalog()

/** the most phrasings that may carry `workspace` without needing it (measured after the fix; shrink-only) */
export const NEEDLESS_MAX = { v1: 2, v2: 2 }

const onTerminal = new Set(manifestFor({ surface: 'terminal', createIndicator: true, manageIndicators: true }).map(c => c.name))
const cases = corpus.intents.filter(i => !isDark(i) && i.needs?.length && i.needs.every(a => onTerminal.has(a)))
  .flatMap(i => phrasingsOf(i).filter(ph => !ph.gaps?.a).map(ph => ({ intent: i, text: ph.text })))

function measure(v2) {
  const host = panelHost('TERMINAL')
  const names = routingNames(host)
  const { terminal: _t, ...bare } = names
  const lost = []
  const needless = []
  for (const { intent, text } of cases) {
    const r = routedNames(text, { host, recentActions: intent.recentActions || [], v2 })
    for (const a of intent.needs) {
      if (!r.names.includes(a) || r.overBudget.includes(groupOfAction(a))) lost.push(`${intent.id}: "${text}" → ${a}`)
    }
    if (intent.needs.some(a => groupOfAction(a) === 'workspace')) continue
    const sent = r.names.some(n => groupOfAction(n) === 'workspace') && r.routing !== null
    const withT = selectGroups(text, { names })
    const noT = selectGroups(text, { names: bare })
    const byWords = withT.matched && withT.selected.includes('workspace') && !(noT.matched && noT.selected.includes('workspace'))
    if (sent && byWords) needless.push(`${intent.id}: "${text}"`)
  }
  return { lost, needless }
}

describe('the Terminal routing corpus (both routings)', () => {
  it('the corpus is not empty and holds the Terminal board\'s own phrasings', () => {
    expect(cases.length).toBeGreaterThan(20)
    expect(cases.some(c => c.intent.id === 'terminal.runCommand')).toBe(true)
  })
  for (const [label, v2] of [['v1', false], ['v2', true]]) {
    it(`${label}: no needed action is lost or cut by the budget, and needless workspace stays at most ${NEEDLESS_MAX[label]}`, () => {
      const { lost, needless } = measure(v2)
      console.log(`[terminal routing ${label}] phrasings ${cases.length} · lost ${lost.length} · needless workspace ${needless.length}`)
      for (const x of needless) console.log(`  needless ${label}: ${x}`)
      expect(lost).toEqual([])
      expect(needless.length).toBeLessThanOrEqual(NEEDLESS_MAX[label])
    })
  }
  // the board's own requests (beyond the corpus) still bring the terminal.* actions on BOTH routings, by their own words
  const BOARD = [
    ['put NVDA GEX in panel 2', 'terminal.runCommand'], ['open AMD DP in panel 3', 'terminal.runCommand'],
    ['run MOST in panel 1', 'terminal.runCommand'], ['load the NVDA chart in panel 4', 'terminal.runCommand'],
    ['make it a 6 panel board with nvda gex', 'terminal.buildBoard'], ['arrange the board as two by three', 'terminal.buildBoard'],
    ['put the dark pool prints beside the chart', 'terminal.runCommand'], ['split the board into four panels', 'terminal.buildBoard'],
    ['sort panel 2 by % change', 'terminal.setPanelView'], ['hide the volume column in panel 1', 'terminal.setPanelView'],
    ['what is on my board?', 'terminal.board'], ['swap panels 1 and 2', 'terminal.buildBoard'],
  ]
  for (const [label, v2] of [['v1', false], ['v2', true]]) {
    it(`${label}: the board's own requests still route the terminal.* actions`, () => {
      const host = panelHost('TERMINAL')
      for (const [text, action] of BOARD) {
        const r = routedNames(text, { host, v2 })
        expect(r.names, `"${text}" → ${action}`).toContain(action)
        expect(r.overBudget, `"${text}": workspace cut by the budget`).not.toContain('workspace')
      }
    })
  }
})
