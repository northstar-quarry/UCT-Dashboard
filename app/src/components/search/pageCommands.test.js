// Lane SR: "Go to" page rows in the search box. Every `to` is a route App.jsx declares, and a page row can never take
// Enter from a ticker (it leads only at six letters or more).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PAGE_COMMANDS, PAGE_LEAD_MIN_CHARS, pageCommandRows } from './pageCommands'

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
