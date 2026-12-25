// Lane SR: "Go to" page rows in the search box. Every `to` is a route App.jsx declares, and a page row can never take
// Enter from a ticker (it leads only at six letters or more).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HELP_ALIASES, HELP_COMMANDS, PAGE_COMMANDS, PAGE_LEAD_MIN_CHARS, pageCommandRows } from './pageCommands'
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

  it('no ticker-length text ever leads with a page', () => {
    // a PAGE row: a Help row's own word typed in full ("ask", "help") leads by its own rule, held further down
    for (const p of PAGE_COMMANDS) {
      for (const ph of p.phrases) {
        for (let n = 1; n < PAGE_LEAD_MIN_CHARS; n++) expect(pageCommandRows(ph.slice(0, n)).lead.filter((r) => r.page)).toEqual([])
      }
    }
    expect(pageCommandRows('alerts').lead.filter((r) => r.page)).toHaveLength(1)   // CONTROL: the filter keeps a page row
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

  // Fix round 2: a Help row's own word typed in full leads, whatever its length ("idea" sat under seven tickers).
  it.each([
    ['report', 'help-problem'], ['bug', 'help-problem'], ['problem', 'help-problem'], ['broken', 'help-problem'],
    ['idea', 'help-idea'], ['suggest', 'help-idea'], ['feature', 'help-idea'], ['share', 'help-idea'],
    ['question', 'help-question'], ['ask', 'help-question'],
  ])('"%s", typed in full, leads with its Help row first (%s)', (q, id) => {
    const { lead, trail } = pageCommandRows(q)
    expect(lead[0]?.id).toBe(id)
    expect(trail.filter((r) => r.help)).toEqual([])                       // and it is not listed twice
  })

  it.each([['repo', 'help-problem'], ['prob', 'help-problem'], ['brok', 'help-problem'], ['ide', 'help-idea'], ['shar', 'help-idea'], ['sugg', 'help-idea'], ['ques', 'help-question']])(
    'part of a word ("%s") is offered under the tickers, never above them', (q, id) => {
      const { lead, trail } = pageCommandRows(q)
      expect(lead.filter((r) => r.help)).toEqual([])
      expect(trail.map((r) => r.id)).toContain(id)
    })

  it.each([
    ['report a problem', 'help-problem'], ['report a', 'help-problem'], ['Share an idea', 'help-idea'],
    ['ask a question', 'help-question'], ['ask a q', 'help-question'],
  ])('the row\'s own name finds it: "%s" leads with %s', (q, id) => {
    expect(pageCommandRows(q).lead.map((r) => r.id)).toEqual([id])
  })

  it('a name half typed never drops the row: "ask a" is under the tickers until it is six letters', () => {
    const { lead, trail } = pageCommandRows('ask a')
    expect(lead).toEqual([])
    expect(trail.map((r) => r.id)).toEqual(['pg-ai-search', 'help-question'])   // the AI Search page's "ask ai" too: pages first
  })

  describe('"help", "support" and "feedback" name Help as a whole', () => {
    const DOORS = ['help-problem', 'help-idea', 'help-question']

    it('the three words, as data', () => {
      expect(HELP_ALIASES).toEqual(['help', 'support', 'feedback'])
    })

    it.each(['help', 'support', 'feedback', 'FEEDBACK '])('"%s" leads with the three doors, in the Help menu\'s order', (q) => {
      expect(pageCommandRows(q).lead.filter((r) => r.help).map((r) => r.id)).toEqual(DOORS)
    })

    it('"support" still opens the Support page on Enter: the page row is first, the doors follow', () => {
      expect(pageCommandRows('support').lead.map((r) => r.id)).toEqual(['pg-support', ...DOORS])
      // "help" is four letters: the page keeps its six-letter rule and stays under the tickers
      expect(pageCommandRows('help')).toMatchObject({ lead: DOORS.map((id) => ({ id })), trail: [{ id: 'pg-support' }] })
    })

    it('six letters on the way to one lead too; a shorter piece offers no door at all', () => {
      expect(helpRows('feedba').map((r) => r.id)).toEqual(DOORS)
      expect(pageCommandRows('feedba').lead.filter((r) => r.help)).toHaveLength(3)
      for (const piece of ['hel', 'sup', 'supp', 'fee', 'feed', 'feedb']) expect(helpRows(piece), piece).toEqual([])
    })

    it('"Your reports" is a place, not a door: the three words do not offer it', () => {
      for (const q of HELP_ALIASES) expect(all(q).map((r) => r.id), q).not.toContain('help-reports')
    })
  })

  // `top`: the text is the start of the row's own label. The palette puts such a row above its own commands
  // (CommandPalette.jsx), so "report" + Enter is the report and not "Earnings prep: reporting soon".
  describe('a row the text names is marked top', () => {
    it.each([
      ['report', 'help-problem'], ['report a prob', 'help-problem'], ['share', 'help-idea'], ['ask', 'help-question'],
      ['your reports', 'help-reports'],
    ])('"%s" names %s', (q, id) => {
      expect(pageCommandRows(q).lead.filter((r) => r.top).map((r) => r.id)).toEqual([id])
    })

    it('a word that only finds the row does not name it, and the key is absent (not false)', () => {
      for (const q of ['bug', 'problem', 'broken', 'idea', 'feature', 'suggest', 'question', 'help', 'support', 'feedback', 'reports']) {
        for (const row of all(q)) expect('top' in row, `${q}: ${row.id}`).toBe(false)
      }
      // "report" names the new report, and only finds the list of reports
      expect(byId('report', 'help-reports')).not.toHaveProperty('top')
    })

    it('no page row is ever top', () => {
      for (const p of PAGE_COMMANDS) for (const ph of p.phrases) expect(all(ph).filter((r) => r.page && 'top' in r)).toEqual([])
    })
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

  it('no PART of a word of ticker length ever leads with a Help row: only the word typed in full does', () => {
    const whole = new Set([...HELP_COMMANDS.flatMap((c) => c.phrases), ...HELP_ALIASES])
    let checked = 0
    for (const ph of whole) {
      for (let n = 1; n < Math.min(PAGE_LEAD_MIN_CHARS, ph.length); n++) {
        const piece = ph.slice(0, n)
        if (whole.has(piece)) continue
        checked += 1
        expect(pageCommandRows(piece).lead.filter((r) => r.help), `"${piece}"`).toEqual([])
      }
    }
    expect(checked).toBeGreaterThan(40)                                    // CONTROL: the loop ran
  })

  it('a phrase matches from its start or from a word inside it, never from the middle of a word', () => {
    expect(helpRows('your').map((r) => r.id)).toEqual(['help-reports'])       // the start of "your reports"
    expect(helpRows('port').map((r) => r.id)).toEqual([])                     // inside "report": no
    expect(helpRows('oblem').map((r) => r.id)).toEqual([])
  })

  it('the pages come first; the Help rows follow', () => {
    expect(pageCommandRows('support').lead.map((r) => [r.id, Boolean(r.page), Boolean(r.help)])).toEqual([
      ['pg-support', true, false], ['help-problem', false, true], ['help-idea', false, true], ['help-question', false, true],
    ])
    // "ask" is the question row's own word (it leads) and starts a word of the AI Search page's "ask ai" (under the tickers)
    expect(pageCommandRows('ask')).toMatchObject({ lead: [{ id: 'help-question' }], trail: [{ id: 'pg-ai-search' }] })
  })

  it('upper case and stray spaces match the same rows', () => {
    expect(pageCommandRows('  PROBLEM ').lead.map((r) => r.id)).toEqual(['help-problem'])
    expect(pageCommandRows('Your   Reports').lead.map((r) => r.id)).toEqual(['help-reports'])
  })
})
