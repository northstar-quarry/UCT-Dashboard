// Wave 13 lane 13B — My Playbook's page rails.
//
//  * R3 on screen: a too-few setup says "too few to judge" and holds its numbers behind a reveal; a
//    thin one says "thin sample" and shows its ranges; a normal one shows the number plainly.
//  * EVERY DISPLAYED NUMBER IS THE AUTHORITY'S: each number token on the page is a payload value
//    run through the page's own formatters (or a count/date the payload carries) — nothing is
//    computed on the client.
//  * NO STAT WITHOUT ITS n: the setup's own count stands beside its name, and a number that rests on
//    another count says so under it.
//  * Every number opens its trades, and the drill lists exactly n of them.
//  * Every pattern finding cites its trades and notes.
//  * Flag off: nothing is fetched and the route sends the member back to Insights.
//
// CONTRACT: the payload is the REAL server's answer to GET /api/j2/my-playbook
// (`__fixtures__/contract`, written by tools/notebook_contract_fixtures.py and held current by
// tests/test_notebook_contract_fixtures.py): a thin setup (Breakout, 24 trades), a normal one
// (Pullback, 25), one with too few (EP, 9), three untagged trades, and two patterns. The
// "every displayed number is the authority's" rail therefore runs on what the server sends.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, render, screen, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import MyPlaybook from './MyPlaybook'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { fmtDollar, fmtPct, fmtPF, fmtR } from '../../lib/playbookFormat'
import { contractBody, contractResponse } from '../../__fixtures__/contract'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const PAYLOAD = contractBody('my-playbook')
const setupNamed = (name) => PAYLOAD.setups.find((x) => x.setup === name)

const json = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

function renderPage(props = {}, route = '/journal-2-0/playbook') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/journal-2-0/playbook" element={<MyPlaybook {...props} />} />
          <Route path="/journal/insights" element={<p>insights page</p>} />
          <Route path="/journal/notebook" element={<p>notebook page</p>} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>,
  )
}

/** Every number-shaped token in the page's text. */
function numberTokens(text) {
  return text.match(/[+-]?\$?\d[\d,]*(?:\.\d+)?(?:%|R)?/g) || []
}

/** The page's text, one text node at a time (`textContent` glues adjacent table cells together). */
function pageText(root) {
  const out = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) out.push(walker.currentNode.nodeValue)
  return out.join(' ')
}

/** Every string the page may legitimately show for a number: each numeric leaf of the payload run
 *  through every formatter the page owns, plus every digit run inside a payload string (dates, the day
 *  as it is written in words, ids, titles). Anything else on screen was computed on the client. */
function allowedTokens(payload) {
  const allowed = new Set()
  const walk = (v) => {
    if (typeof v === 'number') {
      for (const s of [String(v), fmtPct(v), fmtR(v), fmtDollar(v), fmtPF(v), v.toFixed(2)]) {
        for (const t of numberTokens(s)) allowed.add(t)
      }
    } else if (typeof v === 'string') {
      for (const t of numberTokens(v)) allowed.add(t)
      const day = /^\d{4}-\d{2}-(\d{2})/.exec(v)
      if (day) allowed.add(String(Number(day[1])))
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(payload)
  return allowed
}

describe('the recorded playbook carries every band this page words (non-vacuity)', () => {
  it('a thin, a normal and a too-few setup, untagged trades, and two patterns', () => {
    expect(PAYLOAD.setups.map((x) => [x.setup, x.tradeCount, x.sample.band])).toEqual(
      [['Breakout', 24, 'thin'], ['Pullback', 25, 'normal'], ['EP', 9, 'too_few']])
    expect(setupNamed('Breakout').winRateStat).toMatchObject({ k: 12, n: 24, rate: 0.5, range: [0.314, 0.686] })
    expect(setupNamed('EP').winRateStat).toMatchObject({ k: 6, n: 9, rate: 0.6667, range: null })
    expect(PAYLOAD.untagged).toEqual({ count: 3 })
    expect(PAYLOAD.patterns.findings.map((f) => [f.term, f.leans, f.citations.length]))
      .toEqual([['patient', 'wins', 4], ['FOMO', 'losses', 5]])
    for (const x of PAYLOAD.setups) expect(x.trades).toHaveLength(x.tradeCount)
  })
})

describe('My Playbook (wave 13, lane 13B)', () => {
  let calls
  beforeEach(() => {
    calls = []
    latchNotebookFlags({ notebook_playbook_enabled: true })
    globalThis.fetch = vi.fn((url) => {
      calls.push(String(url))
      if (String(url).startsWith('/api/j2/my-playbook')) return json(PAYLOAD)
      return json({})
    })
  })
  afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

  it('words each card by its sample (R3)', async () => {
    renderPage()
    const thin = await screen.findByRole('article', { name: 'Breakout' })
    expect(within(thin).getByText('24 trades, thin sample')).toBeTruthy()
    const win = within(thin).getByText('Win rate').closest('[data-stat]')
    expect(win.textContent).toContain('50%')
    expect(within(win).getByText('12 of 24')).toBeTruthy()
    expect(within(win).getByText('likely 31% to 69%')).toBeTruthy()

    const few = screen.getByRole('article', { name: 'EP' })
    expect(within(few).getByText('9 trades, too few to judge')).toBeTruthy()
    const details = within(few).getByText('Win rate').closest('details')
    expect(details).toBeTruthy()
    expect(details.open).toBe(false)                       // every number is behind the reveal
    expect(details.querySelectorAll('[data-stat]')).toHaveLength(5)
    expect(details.querySelector('summary').textContent).toBe('Show the figures')

    const normal = screen.getByRole('article', { name: 'Pullback' })
    const nWin = within(normal).getByText('Win rate').closest('[data-stat]')
    expect(nWin.textContent).toContain('40%')
    expect(normal.textContent).not.toMatch(/thin sample|too few|likely/i)
    expect(normal.querySelector('details')).toBeNull()
    expect(screen.getByTestId('playbook-untagged').textContent).toContain('3 closed trades have no setup')
    expect(screen.getByTestId('playbook-untagged').querySelector('a')).toHaveAttribute('href', '/journal/trades?seg=closed&sc_all=1')      // of all time, as counted here
  })

  it('every displayed number is found in the authority’s payload', async () => {
    const { container } = renderPage()
    await screen.findByRole('article', { name: 'Breakout' })
    // Open a drill and a pattern's citations so their numbers are on screen too.
    await userEvent.click(screen.getAllByRole('button', { name: /^Win rate 50%/ })[0])
    await userEvent.click(screen.getByRole('button', { name: /Show the 5 trades/ }))
    await userEvent.click(screen.getByRole('button', { name: /Show the 4 trades/ }))
    const tokens = numberTokens(pageText(container))
    expect(tokens.length).toBeGreaterThan(40)             // non-vacuity: the page shows numbers
    const allowed = allowedTokens(PAYLOAD)
    const strays = tokens.filter((t) => !allowed.has(t))
    expect(strays).toEqual([])
  })

  it('the payload check can fail: a number the payload does not carry is caught', () => {
    const allowed = allowedTokens(PAYLOAD)
    expect(allowed.has('61%')).toBe(false)
    expect(numberTokens('win rate 61%').filter((t) => !allowed.has(t))).toEqual(['61%'])
  })

  it('no stat without its n', async () => {
    const { container } = renderPage()
    await screen.findByRole('article', { name: 'Breakout' })
    const cells = [...container.querySelectorAll('[data-stat]')]
    expect(cells.length).toBe(15)                           // 3 setups x 5 stats
    for (const c of cells) {
      const n = Number(c.getAttribute('data-n'))
      const name = `${c.closest('[data-setup]').getAttribute('data-setup')} ${c.getAttribute('data-stat')}`
      expect(n, name).toBeGreaterThan(0)
      const head = c.closest('[data-setup]').querySelector('h3 + [data-n]')
      expect(head.textContent, name).toMatch(new RegExp(`^${head.getAttribute('data-n')} trades`))
      // the count beside the setup's name is this number's own, or the number says its own under it
      if (n !== Number(head.getAttribute('data-n'))) expect(c.textContent, name).toMatch(new RegExp(`(from ${n} trades|of ${n})`))
      if (c.getAttribute('data-stat') === 'Win rate') expect(c.textContent, name).toMatch(new RegExp(`\\d+ of ${n}`))
    }
  })

  it('a number that stands on another count than its setup says so under it', async () => {
    const fewer = structuredClone(PAYLOAD)
    fewer.setups.find((x) => x.setup === 'Pullback').avgRStat = { n: 21, mean: 0.4, band: 'thin', wording: 'thin sample', range: [-0.1, 0.9] }
    fewer.setups.find((x) => x.setup === 'Breakout').avgRStat = { n: 7, mean: 0.4, band: 'too_few', wording: 'too few to judge', range: null }
    fewer.setups.find((x) => x.setup === 'EP').avgRStat = { n: 6, mean: 0.4, band: 'too_few', wording: 'too few to judge', range: null }
    globalThis.fetch = vi.fn((url) => json(String(url).startsWith('/api/j2/my-playbook') ? fewer : {}))
    renderPage()
    const avg = (name) => within(screen.getByRole('article', { name })).getByText('Average R').closest('[data-stat]')
    await screen.findByRole('article', { name: 'Pullback' })
    expect(within(avg('Pullback')).getByText('from 21 trades')).toBeTruthy()
    expect(within(avg('Pullback')).getByText('likely -0.10R to +0.90R')).toBeTruthy()
    // under ten: behind a reveal of its own, though the setup has enough trades
    const reveal = avg('Breakout').querySelector('details')
    expect(reveal.open).toBe(false)
    expect(within(reveal).getByText('Too few to judge').tagName).toBe('SUMMARY')
    expect(within(avg('Breakout')).getByText('from 7 trades')).toBeTruthy()
    // a setup that is too few itself says it once: its figures, asked for, stand open with their counts
    expect(avg('EP').querySelector('details')).toBeNull()
    expect(within(avg('EP')).getByText('from 6 trades')).toBeTruthy()
    expect(screen.getByRole('article', { name: 'EP' }).textContent.match(/too few to judge/gi)).toHaveLength(1)
  })

  it('every number opens the trades it was computed from, exactly n of them', async () => {
    renderPage()
    const card = await screen.findByRole('article', { name: 'Breakout' })
    for (const [label, n] of [['Win rate', 24], ['Average R', 24], ['Expectancy', 24], ['Net P&L', 24]]) {
      await userEvent.click(within(card).getByRole('button', { name: new RegExp(`^${label} `) }))
      const drill = within(card).getByTestId('playbook-drill')
      expect(drill.querySelectorAll('tbody tr').length).toBe(n)
      expect(drill.querySelector('tbody tr a').getAttribute('href')).toMatch(/^\/journal-2-0\/trade\//)
    }
    // A too-few setup still opens its trades, from inside the reveal.
    const few = screen.getByRole('article', { name: 'EP' })
    await userEvent.click(within(few).getByText('Show the figures'))
    await userEvent.click(within(few).getByRole('button', { name: /^Win rate 6 of 9,/ }))
    expect(within(few).getByTestId('playbook-drill').querySelectorAll('tbody tr').length).toBe(9)
  })

  it('under ten trades a win rate is its count, said once, never a percent of so few', async () => {
    renderPage()
    const few = await screen.findByRole('article', { name: 'EP' })
    const win = within(few).getByText('Win rate').closest('[data-stat]')
    expect(win.textContent).toBe('Win rate6 of 9')
    // Enough trades, and only seven of them won or lost: its own fold, with what it stands on beside it.
    const flat = structuredClone(PAYLOAD)
    flat.setups.find((x) => x.setup === 'Breakout').winRateStat = { k: 5, n: 7, rate: 0.7143, band: 'too_few', wording: 'too few to judge', range: null }
    globalThis.fetch = vi.fn((url) => json(String(url).startsWith('/api/j2/my-playbook') ? flat : {}))
    cleanup()
    renderPage()
    const cell = within(await screen.findByRole('article', { name: 'Breakout' })).getByText('Win rate').closest('[data-stat]')
    expect(cell.querySelector('details button').textContent).toBe('5 of 7')
    expect(within(cell).getByText('from 7 trades')).toBeInTheDocument()
    expect(cell.textContent).not.toContain('%')
  })

  // Until 2026-12-31 it went on offering what was on the screen already.
  it('"Show the figures" says Hide while they are open', async () => {
    renderPage()
    const few = await screen.findByRole('article', { name: 'EP' })
    await userEvent.click(within(few).getByText('Show the figures'))
    await userEvent.click(await within(few).findByText('Hide the figures'))
    expect(await within(few).findByText('Show the figures')).toBeInTheDocument()
    expect(few.querySelector('details').open).toBe(false)
  })

  it('an option trade behind a number says what it was and opens in its window, a share trade with the same number on its page', async () => {
    const row = { symbol: 'SPY', result: 'Win', rMultiple: 1.28, pnlDollar: 640, exitDate: '2026-09-29T19:00:00+00:00' }
    const trades = [{ ...row, id: null, strategyId: '7', strategy: 'Call debit spread', tradeRef: 'id:7' }, { ...row, id: '7', symbol: 'AMD', tradeRef: 'id:7' }]
    globalThis.fetch = vi.fn(async (url) => (String(url).startsWith('/api/j2/my-playbook') ? json({ ...PAYLOAD, setups: [{ ...setupNamed('Breakout'), trades }] }) : json({})))
    renderPage()
    const card = await screen.findByRole('article', { name: 'Breakout' })
    await userEvent.click(within(card).getByRole('button', { name: /^Average R / }))
    const rows = [...within(card).getByTestId('playbook-drill').querySelectorAll('tbody tr')]
    expect(rows.map((tr) => [tr.querySelector('a').textContent, tr.querySelector('a').getAttribute('href')])).toEqual([['SPY', '/journal?j2tab=journal&openTrade=7'], ['AMD', '/journal-2-0/trade/7']])
    expect(rows[0].firstElementChild.textContent).toBe('SPY, call debit spread')
  })

  it('every pattern finding cites its trades and notes', async () => {
    renderPage()
    const sec = await screen.findByTestId('playbook-patterns')
    expect(sec.textContent).toContain('Patterns, not proof')
    const f = within(sec).getByText(/before 4 of 6 losses and 1 of 6 wins/)
    expect(f.textContent).toContain('“FOMO”')
    await userEvent.click(within(sec).getByRole('button', { name: /Show the 5 trades and notes/ }))
    const cites = within(sec).getByTestId('pattern-citations').querySelectorAll('[data-cite]')
    expect(cites.length).toBe(5)
    for (const c of cites) {
      const hrefs = [...c.querySelectorAll('a')].map((a) => a.getAttribute('href'))
      expect(hrefs.some((h) => h.startsWith('/journal-2-0/trade/'))).toBe(true)
      expect(hrefs.some((h) => h.startsWith('/journal/notebook?note='))).toBe(true)
    }
  })

  it('"From your notes" links the notes behind a setup', async () => {
    renderPage()
    const card = await screen.findByRole('article', { name: 'Breakout' })
    const notes = PAYLOAD.notesBySetup.Breakout
    expect(notes.length).toBeGreaterThan(0)
    const link = within(card).getByRole('link', { name: notes[0].title })
    expect(link.getAttribute('href')).toBe(`/journal/notebook?note=${notes[0].noteId}`)
    // a setup with no linked note shows no "From your notes" link at all
    expect(PAYLOAD.notesBySetup.Pullback).toEqual([])
    expect(within(screen.getByRole('article', { name: 'Pullback' })).queryByRole('link', { name: /Pre-trade/ })).toBeNull()
  })

  it('a pattern that leans to wins is worded the same honest way', async () => {
    renderPage()
    const sec = await screen.findByTestId('playbook-patterns')
    expect(within(sec).getByText(/before 0 of 6 losses and 4 of 6 wins/).textContent).toContain('“patient”')
  })

  it('a member with no closed trade: no card, the way to start, and why there are no patterns', async () => {
    globalThis.fetch = vi.fn(async (url) => (String(url).startsWith('/api/j2/my-playbook') ? contractResponse('my-playbook.empty') : json({})))
    renderPage()
    expect((await screen.findByTestId('playbook-empty')).textContent)
      .toBe('Tag a closed trade with a setup and it appears here.')
    expect(screen.queryByRole('article')).toBeNull()
    expect(screen.queryByTestId('playbook-untagged')).toBeNull()
    // the server's own sentence for too few noted trades, verbatim
    const message = contractBody('my-playbook.empty').patterns.message
    expect(message).toMatch(/at least 5 wins and 5 losses/)
    expect(screen.getByText(message)).toBeTruthy()
  })

  it('a failed read is an error with Try again, never an empty playbook', async () => {
    let n = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (!String(url).startsWith('/api/j2/my-playbook')) return json({})
      n += 1
      return n === 1 ? contractResponse('my-playbook.signed-out') : contractResponse('my-playbook')
    })
    renderPage()
    expect(await screen.findByText("Couldn't load your playbook.")).toBeTruthy()
    expect(screen.queryByTestId('playbook-empty')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('article', { name: 'Breakout' })).toBeTruthy()
  })

  it('saves a snapshot through the one door and offers to open it', async () => {
    const save = vi.fn(async () => ({ id: 'snap-1' }))
    renderPage({ onSaveSnapshot: save })
    await screen.findByRole('article', { name: 'Breakout' })
    await userEvent.click(screen.getByRole('button', { name: 'Save a snapshot note' }))
    expect(save).toHaveBeenCalledWith(PAYLOAD)
    // The status region is mounted from the start now (lane FIN-A11Y, M-16), so wait for
    // its TEXT rather than for the region itself.
    expect((await screen.findByText(/Snapshot saved/)).closest('[role="status"]')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Open the note' }))
    expect(screen.getByText('notebook page')).toBeTruthy()
  })

  it('a snapshot that could not be saved says so in words, never the error itself', async () => {
    renderPage({ onSaveSnapshot: vi.fn(async () => { throw new Error('HTTP 500 [object Object]') }) })
    await screen.findByRole('article', { name: 'Breakout' })
    await userEvent.click(screen.getByRole('button', { name: 'Save a snapshot note' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The snapshot could not be saved. Try again.')
    expect(screen.getByTestId('my-playbook').textContent).not.toMatch(/HTTP|object Object/)
    expect(screen.getByRole('button', { name: 'Save a snapshot note' })).toBeEnabled()
  })

  it('every dollar figure, its range and its trades are hidden in privacy mode', async () => {
    renderPage()
    const card = await screen.findByRole('article', { name: 'Breakout' })
    await userEvent.click(within(card).getByRole('button', { name: /^Expectancy / }))
    const shown = [...card.querySelectorAll('*')].filter((el) => [...el.childNodes].some((c) => c.nodeType === 3 && c.nodeValue.includes('$')))
    expect(shown.length).toBeGreaterThan(20)
    for (const el of shown) expect(el.closest('[data-private]'), el.textContent).toBeTruthy()
  })

  it('?setup= (Details on Insights) opens the page at that setup, and the keyboard arrives there', async () => {
    const seen = []
    Element.prototype.scrollIntoView = function scrolled() { seen.push(this.getAttribute('data-setup')) }
    const { container } = renderPage({}, '/journal-2-0/playbook?setup=Pullback')
    await screen.findByRole('article', { name: 'Pullback' })
    expect(seen).toEqual(['Pullback'])
    const landings = container.querySelectorAll('[data-route-landing]')
    expect(landings).toHaveLength(1)
    expect(landings[0].textContent).toBe('Pullback')
    delete Element.prototype.scrollIntoView
  })

  it('CONTROL: a setup that is not there leaves the page at its top', async () => {
    const { container } = renderPage({}, '/journal-2-0/playbook?setup=Nothing')
    await screen.findByRole('article', { name: 'Pullback' })
    expect(container.querySelector('[data-route-landing]').textContent).toBe('My Playbook, setups')
  })

  it('flag off: nothing is fetched and the route goes back to Insights', async () => {
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_playbook_enabled: false })
    renderPage()
    expect(await screen.findByText('insights page')).toBeTruthy()
    await settle()
    expect(calls.filter((u) => u.startsWith('/api/j2/my-playbook'))).toEqual([])
  })
})

// S13 (audit 2026-11-05, detail #67): inside the Journal shell (the Notebook sidebar's door) the page goes back to the
// Notebook; from Insights' own route it still goes back to Insights.
describe('My Playbook: the way back (S13)', () => {
  beforeEach(() => {
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_playbook_enabled: true })
    globalThis.fetch = vi.fn(() => json(PAYLOAD))
  })
  afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

  it('at /journal/notebook/playbook: "Back to Notebook" to the Notebook', async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <MemoryRouter initialEntries={['/journal/notebook/playbook']}>
          <Routes><Route path="/journal/notebook/playbook" element={<MyPlaybook />} /></Routes>
        </MemoryRouter>
      </SWRConfig>,
    )
    expect(screen.getByRole('link', { name: 'Back to Notebook' })).toHaveAttribute('href', '/journal/notebook')
    expect(screen.queryByRole('link', { name: 'Back to Insights' })).toBeNull()
    await settle()
  })

  it('CONTROL: at its own route it is still "Back to Insights"', async () => {
    renderPage()
    expect(screen.getByRole('link', { name: 'Back to Insights' })).toHaveAttribute('href', '/journal/insights')
    await settle()
  })
})
