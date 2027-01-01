/**
 * The line over a past day's list ("Friday, June 15, 2018 · 51 of 4,844 stocks matched"). In a narrow list whole pieces
 * go, from the end; no word and no number is cut (it read "51 of 4,844 stoc…" on the ready-made board). jsdom lays
 * nothing out, so this holds the two halves of it: the pieces the text is made of (no-break spaces inside a piece, a
 * place to break before it) and the rules the stylesheet has for them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { render, cleanup, screen } from '@testing-library/react'
import { vi, describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'

vi.mock('../../Watchlists', () => ({ default: (p) => <div data-testid="table">{p.pickSubHeader}</div> }))

import HistoryScanResults from './HistoryScanResults'
import styles from './HistoryScanResults.module.css'

const SPEC = { filters: [{ key: 'adr_pct', op: 'gte', min: 4 }] }
const realFetch = globalThis.fetch
let answer = {}
beforeAll(() => {
  globalThis.fetch = vi.fn(async (url, init) => {
    const day = init?.body ? JSON.parse(init.body).date : '2020-10-21'
    return { ok: true, status: 200, json: async () => ({ job: 'j1', state: 'done', result: {
      requested: day, session: day, universe: 4844, total: 51, entry: '2020-10-22', entry_rule: 'next_session_close',
      rows: Array.from({ length: 51 }, (_, i) => ({ ticker: `T${i}`, price: 10 })), ...answer,
    } }) }
  })
})
afterAll(() => { globalThis.fetch = realFetch })
afterEach(() => { cleanup(); answer = {} })

// each test has a day of its own: an answer is kept per scan and day
const open = (date, given = {}) => {
  answer = given
  return render(<HistoryScanResults scanKey="s" scanName="Scan" spec={SPEC} date={date} metaByKey={{}} onToday={() => {}} />)
}
// the places where a line may break: an ordinary space, and a <wbr>. What stands before the first one is listed, too: ''
// there says the first piece has a place to break before it.
const pieces = () => {
  const rest = document.querySelector(`.${styles.rest}`)
  const walk = (n) => (n.nodeType === 3 ? n.nodeValue : n.nodeName === 'WBR' ? ' ' : [...n.childNodes].map(walk).join(''))
  return walk(rest).split(' ').map((t) => t.replaceAll('\u00a0', ' ').trim())
}

describe('the line over a past day\u2019s list', () => {
  it('the numbers are one piece, the two words behind them go one by one', async () => {
    open('2020-10-21')
    await screen.findByText('Wednesday, October 21, 2020')
    expect(pieces()).toEqual(['', '· 51 of 4,844', 'stocks', 'matched'])
  })

  it('a long list: how many of them are shown is one piece', async () => {
    open('2020-10-20', { total: 1500 })
    await screen.findByText('Tuesday, October 20, 2020')
    expect(pieces()).toEqual(['', '· 1,500 of 4,844', 'stocks', 'matched', '(first 51 shown)'])
  })

  it('a closed day\u2019s note: the day it names is one piece, and the comma goes with the words behind it', async () => {
    open('2024-11-28', { session: '2024-11-27', market_closed: true })
    await screen.findByText('Wednesday, November 27, 2024')
    expect(pieces()).toEqual(['', '· 51 of 4,844', 'stocks', 'matched', '· market closed Nov 28, 2024', ', showing the day before'])
  })

  it('the day says all of it on hover, with the fine print behind it', async () => {
    open('2024-07-04', { session: '2024-07-03', market_closed: true })
    const day = await screen.findByText('Wednesday, July 3, 2024')
    expect(day.title).toMatch(/^51 of 4,844 stocks matched · market closed Jul 4, 2024, showing the day before\. /)
    expect(day.title).toMatch(/Only stocks still listed today are included\.$/)
    expect(day.title).not.toMatch(/\u00a0/)
  })

  it('a scan that cannot go back in time has no count, and the day no hover text', async () => {
    open('2018-06-15', { total: undefined, rows: undefined, refused: [{ key: 'x', label: 'Members', reason: 'we hold no history of it yet' }] })
    expect((await screen.findByText('Friday, June 15, 2018')).hasAttribute('title')).toBe(false)
    expect(pieces()).toEqual([''])
  })

  it('such a scan on a closed day still says why another day stands there', async () => {
    open('2018-07-04', { session: '2018-07-03', market_closed: true, total: undefined, rows: undefined, refused: [{ key: 'x', label: 'Members', reason: 'we hold no history of it yet' }] })
    expect((await screen.findByText('Tuesday, July 3, 2018')).title).toBe('market closed Jul 4, 2018, showing the day before.')
    expect(pieces()).toEqual(['', '· market closed Jul 4, 2018', ', showing the day before'])
  })
})

describe('what the stylesheet does with the pieces', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, 'HistoryScanResults.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (name) => css.match(new RegExp(`(?:^|\\})\\s*${name.replace(/[.:]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] || ''
  const px = (body, what) => body.match(new RegExp(`(?:^|[;\\s])${what}:\\s*(\\d+)px`))?.[1]

  it('one line is as high as the line: what wraps to the second one is not seen', () => {
    const line = rule('.line'), rest = rule('.rest')
    expect(line).toMatch(/display:\s*flex/)
    expect([px(line, 'height'), px(line, 'line-height'), px(rest, 'height')]).toEqual(['22', '22', '22'])
    expect(rest).toMatch(/white-space:\s*normal/)
    expect(rest).toMatch(/overflow:\s*hidden;\s*overflow:\s*clip/)   // a browser without `clip` keeps `hidden`
    expect(rest).not.toMatch(/ellipsis/)
  })

  it('the first piece can go, too: something stands before it', () => {
    expect(rule('.rest::before')).toMatch(/content:\s*''/)
    expect(rule('.rest::before')).toMatch(/display:\s*inline-block/)
  })

  it('the day takes its room first and ends in "…" only when the list is narrower than the day', () => {
    expect(rule('.rest')).toMatch(/flex:\s*1 1 0/)
    expect(rule('.rest')).toMatch(/min-width:\s*0/)
    expect(rule('.day')).toMatch(/flex:\s*0 1 auto/)
    expect(rule('.day')).toMatch(/min-width:\s*0/)
    expect(rule('.day')).toMatch(/white-space:\s*nowrap/)
    expect(rule('.day')).toMatch(/text-overflow:\s*ellipsis/)
    expect(rule('.dayNav')).toMatch(/flex:\s*none/)
  })
})
