// Lane SR: "Go to" page rows in the search box. Every `to` is a route App.jsx declares, and a page row can never take
// Enter from a ticker (it leads only at six letters or more).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HELP_COMMANDS, PAGE_COMMANDS, PAGE_LEAD_MIN_CHARS, pageCommandRows } from './pageCommands'
import { HELP_DOORS } from '../feedbackDoor'
import { UICON_NAMES } from '../ui/UIcon'

const APP = readFileSync(join(process.cwd(), 'src/App.jsx'), 'utf8')
const ROUTES = new Set([...APP.matchAll(/path="([^"]+)"/g)].map((m) => m[1]))

describe('page commands', () => {
  it('reads the route table (non-vacuous)', () => {
    expect(ROUTES.size).toBeGreaterThan(40)
    expect(ROUTES.has('/alerts')).toBe(true)
  })

  it.each(PAGE_COMMANDS.map((p) => [p.id, p.to]))('%s opens a real route (%s)', (_id, to) => {
    expect(ROUTES.has(to)).toBe(true)
  })

  it.each([
    ['alerts', 'pg-alerts'], ['morning wire', 'pg-wire'], ['settings', 'pg-settings'], ['MORNIN', 'pg-wire'],
  ])('"%s" leads with its page', (q, id) => {
    expect(pageCommandRows(q).lead.map((r) => r.id)).toContain(id)
  })

  it.each([['wire', 'pg-wire'], ['aler', 'pg-alerts'], ['sett', 'pg-settings'], ['flow', 'pg-options-flow']])(
    'a short match "%s" is offered under the tickers, never above them', (q, id) => {
      const { lead, trail } = pageCommandRows(q)
      expect(lead).toEqual([])
      expect(trail.map((r) => r.id)).toContain(id)
    })

  it('no ticker-length text ever leads', () => {
    for (const p of PAGE_COMMANDS) {
      for (const ph of p.phrases) {
        for (let n = 1; n < PAGE_LEAD_MIN_CHARS; n++) expect(pageCommandRows(ph.slice(0, n)).lead).toEqual([])
      }
    }
  })

  it('two letters match nothing, and the row is a navigating command', () => {
    expect(pageCommandRows('al')).toEqual({ lead: [], trail: [] })
    const [row] = pageCommandRows('settings').lead
    expect(row).toMatchObject({ kind: 'command', to: '/settings', label: 'Go to Settings' })
  })
})

// Release 2 of Help (2026-12-23, spec B7d): four Help rows in the same search box. Three open the report panel over
// the page (a door: nothing navigates); "Your reports" goes to the Support page. None says "Go to".
describe('help commands', () => {
  const all = (q) => { const { lead, trail } = pageCommandRows(q); return [...lead, ...trail] }
  const helpRows = (q) => all(q).filter((r) => r.help)
  const byId = (q, id) => all(q).find((r) => r.id === id)

  it('there are exactly four, with the spec\'s words, in order', () => {
    expect(HELP_COMMANDS.map((c) => c.label)).toEqual(['Report a problem', 'Share an idea', 'Ask a question', 'Your reports'])
    expect(HELP_COMMANDS.map((c) => c.id)).toEqual(['help-problem', 'help-idea', 'help-question', 'help-reports'])
    expect(new Set([...PAGE_COMMANDS, ...HELP_COMMANDS].map((c) => c.id)).size).toBe(PAGE_COMMANDS.length + HELP_COMMANDS.length)
  })

  it('the phrases, row by row, are the spec\'s', () => {
    expect(Object.fromEntries(HELP_COMMANDS.map((c) => [c.label, c.phrases]))).toEqual({
      'Report a problem': ['report', 'problem', 'bug', 'broken'],
      'Share an idea': ['idea', 'feature', 'suggest', 'share'],
      'Ask a question': ['question', 'ask'],
      'Your reports': ['reports', 'your reports'],
    })
  })

  it.each([
    ['problem', 'help-problem', 'Report a problem', HELP_DOORS.problem],
    ['broken', 'help-problem', 'Report a problem', HELP_DOORS.problem],
    ['feature', 'help-idea', 'Share an idea', HELP_DOORS.idea],
    ['suggest', 'help-idea', 'Share an idea', HELP_DOORS.idea],
    ['question', 'help-question', 'Ask a question', HELP_DOORS.question],
  ])('"%s" leads with a door row: %s "%s"', (q, id, label, door) => {
    const row = pageCommandRows(q).lead.find((r) => r.id === id)
    expect(row).toEqual({ kind: 'command', id, label, icon: 'help', action: 'door', door, keywords: [], help: true })
    expect(row.to).toBeUndefined()                                        // nothing navigates
  })

  // A row names its icon as data, so the JSX name rail (ui/UIcon.names.rail.test.js) cannot see it: a name the set
  // does not have would draw the row with no icon and no error.
  it('every page and Help row names an icon the set has, and the three doors draw the Help glyph', () => {
    const have = new Set(UICON_NAMES)
    expect([...PAGE_COMMANDS, ...HELP_COMMANDS].filter((c) => !have.has(c.icon)).map((c) => `${c.id}: ${c.icon}`)).toEqual([])
    expect(HELP_COMMANDS.filter((c) => c.door).map((c) => c.icon)).toEqual(['help', 'help', 'help'])
  })

  it('the three doors are the Help host\'s own, one per kind', () => {
    expect(HELP_COMMANDS.filter((c) => c.door).map((c) => c.door)).toEqual(['help:problem', 'help:idea', 'help:question'])
    expect(HELP_COMMANDS.filter((c) => c.door).map((c) => c.door)).toEqual([HELP_DOORS.problem, HELP_DOORS.idea, HELP_DOORS.question])
  })

  it('"Your reports" is a navigating row to /support, a real route, and not a door', () => {
    expect(ROUTES.has('/support')).toBe(true)
    const row = pageCommandRows('reports').lead.find((r) => r.id === 'help-reports')
    expect(row).toEqual({ kind: 'command', id: 'help-reports', label: 'Your reports', icon: 'document', to: '/support', keywords: [], help: true })
    expect(row.action).toBeUndefined()
    expect(pageCommandRows('your reports').lead.map((r) => r.id)).toEqual(['help-reports'])
    // "reports" is past "report": only the list of reports answers it
    expect(helpRows('reports').map((r) => r.id)).toEqual(['help-reports'])
  })

  it('"report" offers both the new report and the list of reports', () => {
    expect(pageCommandRows('report').lead.map((r) => r.id)).toEqual(['help-problem', 'help-reports'])
  })

  it('no Help row says "Go to", and every page row still does', () => {
    for (const c of HELP_COMMANDS) {
      for (const ph of c.phrases) {
        const row = byId(ph, c.id)
        expect(row, `${c.id} for "${ph}"`).toBeTruthy()
        expect(row.label).toBe(c.label)
        expect(row.label).not.toMatch(/^go to/i)
      }
    }
    expect(byId('settings', 'pg-settings').label).toBe('Go to Settings')    // CONTROL
  })

  it.each([['bug', 'help-problem'], ['idea', 'help-idea'], ['share', 'help-idea'], ['ask', 'help-question'], ['repo', 'help-problem'], ['prob', 'help-problem']])(
    'a short match "%s" is offered under the tickers, never above them', (q, id) => {
      const { lead, trail } = pageCommandRows(q)
      expect(lead.filter((r) => r.help)).toEqual([])
      expect(trail.map((r) => r.id)).toContain(id)
    })

  it('three letters are needed: two match nothing, for every phrase of every Help row', () => {
    for (const c of HELP_COMMANDS) {
      for (const ph of c.phrases) {
        for (const n of [1, 2]) expect(pageCommandRows(ph.slice(0, n)), `"${ph.slice(0, n)}"`).toEqual({ lead: [], trail: [] })
        expect(all(ph.slice(0, 3)).map((r) => r.id), `"${ph.slice(0, 3)}"`).toContain(c.id)
      }
    }
    for (const two of ['re', 'bu', 'id', 'as', 'qu', 'yo', 'sh', 'fe', 'pr', 'br', 'su']) expect(pageCommandRows(two)).toEqual({ lead: [], trail: [] })
  })

  it('no ticker-length text ever leads with a Help row', () => {
    for (const c of HELP_COMMANDS) {
      for (const ph of c.phrases) {
        for (let n = 1; n < PAGE_LEAD_MIN_CHARS; n++) expect(pageCommandRows(ph.slice(0, n)).lead, `"${ph.slice(0, n)}"`).toEqual([])
      }
    }
  })

  it('a phrase matches from its start or from a word inside it, never from the middle of a word', () => {
    expect(helpRows('your').map((r) => r.id)).toEqual(['help-reports'])       // the start of "your reports"
    expect(helpRows('port').map((r) => r.id)).toEqual([])                     // inside "report": no
    expect(helpRows('oblem').map((r) => r.id)).toEqual([])
  })

  it('the pages come first; the Help rows follow', () => {
    // "ask" starts a word of the AI Search page's "ask ai" and the question row's "ask"
    expect(pageCommandRows('ask').trail.map((r) => r.id)).toEqual(['pg-ai-search', 'help-question'])
  })

  it('upper case and stray spaces match the same rows', () => {
    expect(pageCommandRows('  PROBLEM ').lead.map((r) => r.id)).toEqual(['help-problem'])
    expect(pageCommandRows('Your   Reports').lead.map((r) => r.id)).toEqual(['help-reports'])
  })
})
