// The owner's "From Discord" card (Release 6 spec B5, D3; rulings R6-2 and R6-3). The list and the mark route are
// answered here by a small stand-in for the server, so a mark really moves a row from one tab to the other.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SWRConfig } from 'swr'
import DiscordReports, { CARD_ID, DISCORD_REPORTS_URL } from './DiscordReports'
import {
  agoWords, cleanReports, deleteDay, discordLinks, foldsByLines, fromLine, keepLine, prefillFor, rowHead, titleLine,
} from './discordReportsCopy'
import { OPEN_REPORT_EVENT } from '../feedbackDoor'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/DiscordReports.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SRC = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/DiscordReports.jsx'), 'utf8')

/** A server-style stamp (UTC, no zone) this many hours ago. */
const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString().slice(0, 19).replace('T', ' ')
const THEIR_WORDS = 'The breadth page shows yesterday after the open.\nIt fixed itself when I reloaded.'

let rows          // what the stand-in server holds
let calls         // every request: { url, method, body }
let listAnswer    // (url) => a response, to override the list
let markAnswer    // (id, as) => a response, to override the mark route
let asked         // every report panel asked for through the door

const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const onAsk = (e) => asked.push(e.detail)

function serve(url, init = {}) {
  const u = String(url)
  const method = init.method || 'GET'
  calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : undefined })
  if (method === 'GET' && u.startsWith(DISCORD_REPORTS_URL + '?')) {
    if (listAnswer) return listAnswer(u)
    const status = new URL(u, 'http://x').searchParams.get('status')
    const isNew = (r) => r.status === 'new'
    const shown = status === 'new' ? rows.filter(isNew) : status === 'marked' ? rows.filter((r) => !isNew(r)) : rows
    return answer({ new: rows.filter(isNew).length, reports: shown })
  }
  const m = /\/discord-reports\/([^/]+)\/mark$/.exec(u)
  if (method === 'POST' && m) {
    const id = decodeURIComponent(m[1])
    const as = JSON.parse(init.body).as
    if (markAnswer) return markAnswer(id, as)
    const row = rows.find((r) => r.id === id)
    if (!row) return answer({ detail: 'Report not found' }, 404)
    row.status = as
    row.marked_at = as === 'new' ? null : hoursAgo(0)
    row.delete_on = as === 'new' ? '2027-12-22' : '2027-06-22'
    return answer({ ok: true, report: row })
  }
  return answer({}, 404)
}

beforeEach(() => {
  rows = [
    { id: 'd1', public_no: 1043, kind: 'problem', words: THEIR_WORDS, discord_user_id: '11122233344455566', discord_name: 'Marek',
      user_url: 'https://discord.com/users/11122233344455566', channel_url: 'https://discord.com/channels/900/800',
      status: 'new', marked_at: null, delete_on: '2027-12-22', created_at: hoursAgo(2) },
    { id: 'd2', public_no: 1044, kind: 'idea', words: 'A dark print button would help.', discord_user_id: '22233344455566677', discord_name: 'Ines',
      user_url: 'https://discord.com/users/22233344455566677', channel_url: null,
      status: 'new', marked_at: null, delete_on: '2027-12-24', created_at: hoursAgo(0.1) },
    { id: 'd3', public_no: 1040, kind: 'question', words: 'Where is the weekly RS screen?', discord_user_id: '33344455566677788', discord_name: 'Tobi',
      user_url: 'https://discord.com/users/33344455566677788', channel_url: 'https://discord.com/channels/900/801',
      status: 'handled', marked_at: hoursAgo(49), delete_on: '2027-06-21', created_at: hoursAgo(80) },
  ]
  calls = []
  asked = []
  listAnswer = null
  markAnswer = null
  globalThis.fetch = vi.fn(async (url, init) => serve(url, init))
  window.addEventListener(OPEN_REPORT_EVENT, onAsk)
  window.history.replaceState(null, '', '/admin?section=support')
})
afterEach(() => {
  cleanup()
  window.removeEventListener(OPEN_REPORT_EVENT, onAsk)
  delete Element.prototype.scrollIntoView
  vi.restoreAllMocks()
})

const renderCard = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><DiscordReports /></SWRConfig>,
)
const card = () => document.getElementById(CARD_ID)
const row = (id) => card().querySelector(`[data-discord-report="${id}"]`)
const rowIds = () => Array.from(card().querySelectorAll('[data-discord-report]')).map((li) => li.dataset.discordReport)
const tab = (name) => within(card()).getByRole('tab', { name })
const posts = () => calls.filter((c) => c.method === 'POST')
const gets = () => calls.filter((c) => c.method === 'GET').map((c) => c.url)
const frames = async (n = 2) => {
  for (let i = 0; i < n; i += 1) await act(async () => { await new Promise((r) => requestAnimationFrame(() => r())) })
}

describe('the card and its two tabs', () => {
  it('mounts with no props, is titled with how many are new, and says what these are', async () => {
    renderCard()
    expect(await screen.findByRole('heading', { level: 2, name: 'From Discord (2)' })).toBeTruthy()
    expect(card().tagName).toBe('SECTION')
    expect(card().id).toBe('from-discord')
    expect(card().getAttribute('aria-labelledby')).toBe(within(card()).getByRole('heading', { level: 2 }).id)
    expect(card()).toHaveTextContent('Sent with /report in Discord. Nobody is emailed and there is no conversation.')
  })

  it('opens on "New": the first read asks for the new ones, oldest first as the server sends them', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(gets()[0]).toBe('/api/auth/admin/discord-reports?status=new&limit=100')
    expect(tab('New').getAttribute('aria-selected')).toBe('true')
    expect(tab('Marked').getAttribute('aria-selected')).toBe('false')
    expect(within(card()).getByRole('tablist').getAttribute('aria-label')).toBe('Show Discord reports')
    expect(within(card()).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('New').id)
  })

  it('"Marked" reads the marked ones and shows them', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    expect(gets()).toContain('/api/auth/admin/discord-reports?status=marked&limit=100')
    expect(tab('Marked').getAttribute('aria-selected')).toBe('true')
    expect(within(card()).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab('Marked').id)
    // the title still counts the NEW ones
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('From Discord (2)')
  })

  it('Left and Right move between the tabs, and only the chosen tab is in the Tab order', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(tab('New').tabIndex).toBe(0)
    expect(tab('Marked').tabIndex).toBe(-1)
    tab('New').focus()
    fireEvent.keyDown(tab('New'), { key: 'ArrowRight' })
    await waitFor(() => expect(tab('Marked').getAttribute('aria-selected')).toBe('true'))
    expect(document.activeElement).toBe(tab('Marked'))
    fireEvent.keyDown(tab('Marked'), { key: 'ArrowLeft' })
    await waitFor(() => expect(tab('New').getAttribute('aria-selected')).toBe('true'))
    expect(document.activeElement).toBe(tab('New'))
  })

  it('nothing new: "Nothing new from Discord." and a title with no number', async () => {
    rows = rows.filter((r) => r.status !== 'new')
    renderCard()
    expect(await within(card()).findByText('Nothing new from Discord.')).toBeTruthy()
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('From Discord')
    expect(rowIds()).toEqual([])
  })

  it('nothing marked: "Nothing marked yet."', async () => {
    rows = rows.filter((r) => r.status === 'new')
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(tab('Marked'))
    expect(await within(card()).findByText('Nothing marked yet.')).toBeTruthy()
    expect(within(card()).queryByText('Nothing new from Discord.')).toBeNull()
  })

  it('while the list is on its way: three grey lines and aria-busy, and no words yet', async () => {
    let release
    listAnswer = () => new Promise((r) => { release = () => r(answer({ new: 0, reports: [] })) })
    renderCard()
    const panel = within(card()).getByRole('tabpanel')
    expect(panel.getAttribute('aria-busy')).toBe('true')
    expect(panel.querySelectorAll('[data-discord-wait] > span')).toHaveLength(3)
    expect(panel.querySelector('[data-discord-wait]').getAttribute('aria-hidden')).toBe('true')
    expect(within(card()).queryByText('Nothing new from Discord.')).toBeNull()
    await act(async () => { release() })
    await within(card()).findByText('Nothing new from Discord.')
    expect(panel.getAttribute('aria-busy')).toBeNull()
  })

  it('the list could not be read: the sentence, as an alert, and "Try again" reads it again', async () => {
    listAnswer = () => answer({ detail: 'boom' }, 500)
    renderCard()
    const alert = await within(card()).findByRole('alert')
    expect(alert).toHaveTextContent('We couldn’t load the Discord reports.')
    expect(rowIds()).toEqual([])
    listAnswer = null
    const before = gets().length
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(gets().length).toBe(before + 1)
    expect(within(card()).queryByRole('alert')).toBeNull()
  })

  it('an answer that is not a list is read as an empty one, not a crash', async () => {
    listAnswer = () => answer({ ok: true })
    renderCard()
    expect(await within(card()).findByText('Nothing new from Discord.')).toBeTruthy()
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('From Discord')
  })
})

describe('a row', () => {
  it('shows the number, the kind and how long ago; the words as typed; and the name they had', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const r = row('d1')
    expect(r).toHaveTextContent('R-1043 · Problem · 2 hours ago')
    const words = r.querySelector('[data-discord-words]')
    expect(words.textContent).toBe(THEIR_WORDS)                       // the line break is in the text, not flattened
    expect(within(r).getByText('From Marek')).toBeTruthy()
    expect(r.querySelector('[data-discord-status]').textContent).toBe('New')
    expect(row('d2')).toHaveTextContent('R-1044 · Idea · 6 minutes ago')
  })

  it('both links go to Discord in a new tab with rel="noopener noreferrer"', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const person = within(row('d1')).getByRole('link', { name: 'Open this person in Discord' })
    const channel = within(row('d1')).getByRole('link', { name: 'Open the channel' })
    expect(person.getAttribute('href')).toBe('https://discord.com/users/11122233344455566')
    expect(channel.getAttribute('href')).toBe('https://discord.com/channels/900/800')
    for (const a of [person, channel]) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })

  it('a report from a direct message has no channel link', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(within(row('d2')).getByRole('link', { name: 'Open this person in Discord' })).toBeTruthy()
    expect(within(row('d2')).queryByRole('link', { name: 'Open the channel' })).toBeNull()
  })

  it('a new row has "No reply needed" and "Handled"; a marked row has "Put back" and its pill says how it was marked', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(within(row('d1')).getAllByRole('button').map((b) => b.textContent)).toEqual(['No reply needed', 'Handled', 'Report this myself'])
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    expect(within(row('d3')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Put back', 'Report this myself'])
    expect(row('d3').querySelector('[data-discord-status]').textContent).toBe('Handled')
    rows[2].status = 'no_reply'
    fireEvent.click(tab('New'))
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(row('d3')?.querySelector('[data-discord-status]').textContent).toBe('No reply needed'))
  })

  it('says when it will be deleted, with the date the server sent (ruling R6-2)', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(row('d1').querySelector('[data-discord-keep]').textContent).toMatch(/^Not marked\. Deleted on December 22(, 2027)?\.$/)   // (its year is left out in 2027: `deleteDay` below)
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    expect(row('d3').querySelector('[data-discord-keep]').textContent).toMatch(/^Marked 2 days ago\. Deleted on June 21(, 2027)?\.$/)
  })

  it('no date from the server: no date is made up', async () => {
    rows[0].delete_on = null
    rows[2].delete_on = null
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(row('d1').querySelector('[data-discord-keep]')).toBeNull()
    expect(row('d1').textContent).not.toMatch(/Deleted on/)
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    expect(row('d3').querySelector('[data-discord-keep]').textContent).toBe('Marked 2 days ago.')
  })
})

describe('long words fold after six lines', () => {
  const seven = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n')
  const folded = (el) => /wordsFolded/.test(el.className)

  it('a report of seven lines is folded with "Show all", which unfolds it and offers "Show less"', async () => {
    rows[0].words = seven
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const words = row('d1').querySelector('[data-discord-words]')
    expect(words.textContent).toBe(seven)                             // all of it is in the page either way
    expect(folded(words)).toBe(true)
    const more = within(row('d1')).getByRole('button', { name: 'Show all' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-controls')).toBe(words.id)
    fireEvent.click(more)
    expect(folded(words)).toBe(false)
    const less = within(row('d1')).getByRole('button', { name: 'Show less' })
    expect(less).toBe(more)                                           // the same button, so focus stays on it
    expect(less.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(less)
    expect(folded(words)).toBe(true)
  })

  it('a report of six lines or fewer has no "Show all"', async () => {
    rows[0].words = seven.split('\n').slice(0, 6).join('\n')
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(within(row('d1')).queryByRole('button', { name: 'Show all' })).toBeNull()
    expect(within(row('d2')).queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('on a real screen the measure decides: one long line that wraps past six lines folds too', async () => {
    const heights = { scroll: 240, client: 117 }
    const sh = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function scrollH() { return this.hasAttribute('data-discord-words') ? heights.scroll : 0 })
    const ch = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function clientH() { return this.hasAttribute('data-discord-words') ? heights.client : 0 })
    rows = [rows[0]]
    rows[0].words = 'one long line with no break in it at all '.repeat(30)
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1']))
    expect(await within(row('d1')).findByRole('button', { name: 'Show all' })).toBeTruthy()
    cleanup()
    // and seven short lines that fit (a measure that finds nothing hidden) get no button
    heights.scroll = 117
    rows[0].words = seven
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1']))
    expect(within(row('d1')).queryByRole('button', { name: 'Show all' })).toBeNull()
    sh.mockRestore()
    ch.mockRestore()
  })

  it('the fold is six lines in the stylesheet, and the words keep their line breaks', () => {
    expect(CSS).toMatch(/\.wordsFolded\s*\{[^}]*-webkit-line-clamp:\s*6[^}]*overflow:\s*hidden/)
    expect(CSS).toMatch(/\.words\s*\{[^}]*white-space:\s*pre-wrap/)
    expect(foldsByLines(seven)).toBe(true)
    expect(foldsByLines(seven.split('\n').slice(0, 6).join('\n'))).toBe(false)
    expect(foldsByLines('')).toBe(false)
  })
})

describe('marking', () => {
  it.each([
    ['No reply needed', 'no_reply', 'Marked as no reply needed.'],
    ['Handled', 'handled', 'Marked as handled.'],
  ])('"%s" posts { as: "%s" } for that row, reads the list again and says so', async (name, as, said) => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const before = gets().length
    fireEvent.click(within(row('d1')).getByRole('button', { name }))
    await waitFor(() => expect(rowIds()).toEqual(['d2']))
    expect(posts()).toEqual([{ url: '/api/auth/admin/discord-reports/d1/mark', method: 'POST', body: { as } }])
    expect(gets().length).toBeGreaterThan(before)
    expect(within(card()).getByRole('status').textContent).toBe(said)
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('From Discord (1)')
    // the row is on the other tab now, read fresh
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toContain('d1'))
    expect(row('d1').querySelector('[data-discord-status]').textContent).toBe(name)
    expect(row('d1').querySelector('[data-discord-keep]').textContent).toMatch(/^Marked just now\. Deleted on June 22(, 2027)?\.$/)
  })

  it('"Put back" posts { as: "new" } and the row is new again', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    fireEvent.click(within(row('d3')).getByRole('button', { name: 'Put back' }))
    await within(card()).findByText('Nothing marked yet.')
    expect(posts()).toEqual([{ url: '/api/auth/admin/discord-reports/d3/mark', method: 'POST', body: { as: 'new' } }])
    expect(within(card()).getByRole('status').textContent).toBe('Put back in New.')
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('From Discord (3)')
    fireEvent.click(tab('New'))
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2', 'd3']))
  })

  it('after a mark the focus is on the card, which stays, not on a button that has gone', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const press = within(row('d1')).getByRole('button', { name: 'Handled' })
    press.focus()
    fireEvent.click(press)
    await waitFor(() => expect(rowIds()).toEqual(['d2']))
    expect(document.activeElement).toBe(card())
    expect(card().tabIndex).toBe(-1)
  })

  it('while a mark is out the mark buttons are aria-disabled (never natively disabled) and a second press does nothing', async () => {
    let release
    markAnswer = () => new Promise((r) => { release = () => r(answer({ ok: true, report: {} })) })
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    await waitFor(() => expect(within(row('d2')).getByRole('button', { name: 'Handled' }).getAttribute('aria-disabled')).toBe('true'))
    for (const b of within(card()).getAllByRole('button')) expect(b.disabled).toBe(false)
    fireEvent.click(within(row('d2')).getByRole('button', { name: 'No reply needed' }))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    expect(posts()).toHaveLength(1)
    await act(async () => { release() })
    await waitFor(() => expect(within(row('d2')).getByRole('button', { name: 'Handled' }).getAttribute('aria-disabled')).toBeNull())
  })

  it.each([
    [404, 'Report not found'],
    [400, 'Unknown mark'],
  ])('a refusal (%i) shows the server\'s own sentence and the row stays', async (status, detail) => {
    markAnswer = () => answer({ detail }, status)
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    await waitFor(() => expect(within(card()).getByRole('status').textContent).toBe(detail))
    expect(within(card()).getByRole('status').className).toMatch(/saidBad/)
    expect(rowIds()).toEqual(['d1', 'd2'])
  })

  it('any other failure: "That didn’t go through. Try again.", never the server\'s raw text', async () => {
    markAnswer = () => answer({ detail: 'Traceback (most recent call last)' }, 500)
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    await waitFor(() => expect(within(card()).getByRole('status').textContent).toBe('That didn’t go through. Try again.'))
    expect(card().textContent).not.toMatch(/Traceback/)
    // and a press after it works again
    markAnswer = null
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    await waitFor(() => expect(rowIds()).toEqual(['d2']))
    expect(within(card()).getByRole('status').textContent).toBe('Marked as handled.')
  })

  it('reading the card sends nothing: every request before a press is a read', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  })
})

describe('"Report this myself" (ruling R6-3)', () => {
  it.each([
    ['d1', 'problem', 'From Discord report 1043: '],
    ['d2', 'idea', 'From Discord report 1044: '],
  ])('on row %s opens the report panel as "%s" with only the number in the box, and hands focus back to the button', async (id, kind, prefill) => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const press = within(row(id)).getByRole('button', { name: 'Report this myself' })
    fireEvent.click(press)
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0].kind).toBe(kind)
    expect(asked[0].prefill).toBe(prefill)
    expect(asked[0].returnTo).toBe(press)
    expect(asked[0].context).toBeNull()
  })

  it('the box holds no word of theirs: not their report, not their name, not their id', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Report this myself' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    const box = asked[0].prefill.toLowerCase()
    const theirs = THEIR_WORDS.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2)
    expect(theirs.length).toBeGreaterThan(8)
    const mine = new Set(['from', 'discord', 'report', '1043'])
    for (const w of theirs) if (!mine.has(w)) expect(box).not.toContain(w)
    expect(box).not.toContain('marek')
    expect(box).not.toContain('11122233344455566')
    expect(asked[0].prefill).toBe('From Discord report 1043: ')
    // nothing else of the row rides along either
    expect(JSON.stringify({ ...asked[0], returnTo: null })).not.toContain('breadth')
  })

  it('sends nothing and marks nothing: no request leaves, and the row stays new', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const before = calls.length
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Report this myself' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    await frames()
    expect(calls.length).toBe(before)
    expect(posts()).toEqual([])
    expect(rowIds()).toEqual(['d1', 'd2'])
    expect(row('d1').querySelector('[data-discord-status]').textContent).toBe('New')
  })

  it('is on a marked row too, and says what it does under the button', async () => {
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    const press = within(row('d1')).getByRole('button', { name: 'Report this myself' })
    const hint = document.getElementById(press.getAttribute('aria-describedby'))
    expect(hint.textContent).toBe('It becomes your own report. Write it in your words, then you can send it to the developers.')
    expect(row('d1').contains(hint)).toBe(true)
    fireEvent.click(tab('Marked'))
    await waitFor(() => expect(rowIds()).toEqual(['d3']))
    fireEvent.click(within(row('d3')).getByRole('button', { name: 'Report this myself' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]).toMatchObject({ kind: 'question', prefill: 'From Discord report 1040: ' })
  })

  it('works while a mark is out: it is not one of the buttons that wait', async () => {
    markAnswer = () => new Promise(() => {})
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    fireEvent.click(within(row('d1')).getByRole('button', { name: 'Handled' }))
    const press = within(row('d2')).getByRole('button', { name: 'Report this myself' })
    expect(press.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(press)
    await waitFor(() => expect(asked).toHaveLength(1))
  })
})

describe('the digest link (#from-discord)', () => {
  it('scrolls the card into view when the address ends in #from-discord', async () => {
    const scrolled = []
    Element.prototype.scrollIntoView = function scrollIntoView(o) { scrolled.push([this.id, o]) }
    window.history.replaceState(null, '', '/admin?section=support#from-discord')
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(scrolled.length).toBeGreaterThanOrEqual(2)                  // when it mounts, and again once its rows are in
    expect(scrolled.every(([id, o]) => id === 'from-discord' && o.block === 'start')).toBe(true)
  })

  it('does not scroll on any other address, and does when the address changes to it', async () => {
    const scrolled = []
    Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.id) }
    window.history.replaceState(null, '', '/admin?section=support#whats-new-editor')
    renderCard()
    await waitFor(() => expect(rowIds()).toEqual(['d1', 'd2']))
    expect(scrolled).toEqual([])
    window.history.replaceState(null, '', '/admin?section=support#from-discord')
    act(() => { window.dispatchEvent(new Event('hashchange')) })
    expect(scrolled).toEqual(['from-discord'])
  })
})

describe('the words and their shaping (discordReportsCopy.js)', () => {
  const NOW = Date.UTC(2026, 11, 24, 18, 0, 0)
  const at = (ms) => new Date(NOW - ms).toISOString().slice(0, 19).replace('T', ' ')
  const MIN = 60000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR

  it.each([
    [20 * 1000, 'just now'],
    [MIN, '1 minute ago'],
    [59 * MIN, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [2 * HOUR + 5 * MIN, '2 hours ago'],
    [DAY, '1 day ago'],
    [2 * DAY + HOUR, '2 days ago'],
    [30 * DAY, '30 days ago'],
    [40 * DAY, 'on November 14'],
    [400 * DAY, 'on November 19, 2025'],
  ])('%i ms ago reads "%s"', (ms, words) => {
    expect(agoWords(at(ms), NOW)).toBe(words)
  })

  it('a stamp from the future, nothing and nonsense', () => {
    expect(agoWords(at(-5 * MIN), NOW)).toBe('just now')
    expect(agoWords('', NOW)).toBe('')
    expect(agoWords(null, NOW)).toBe('')
    expect(agoWords('not a date', NOW)).toBe('')
  })

  it('a zone-less server stamp is read as UTC, not as local time', () => {
    expect(agoWords('2026-12-24 16:00:00', NOW)).toBe('2 hours ago')
    expect(agoWords('2026-12-24T16:00:00Z', NOW)).toBe('2 hours ago')
  })

  it('the row head leaves out what it does not know', () => {
    expect(rowHead({ public_no: 1043, kind: 'problem', created_at: at(2 * HOUR) }, NOW)).toBe('R-1043 · Problem · 2 hours ago')
    expect(rowHead({ public_no: 7, kind: 'question', created_at: null }, NOW)).toBe('R-7 · Question')
    expect(rowHead({ kind: 'something else', created_at: at(MIN) }, NOW)).toBe('Problem · 1 minute ago')
  })

  it('the title counts only whole numbers above zero', () => {
    expect(titleLine(3)).toBe('From Discord (3)')
    expect(titleLine(0)).toBe('From Discord')
    expect(titleLine(null)).toBe('From Discord')
    expect(titleLine('3')).toBe('From Discord')
  })

  it('the name: as it was, or "someone in Discord" when none was kept', () => {
    expect(fromLine({ discord_name: '  Marek  ' })).toBe('From Marek')
    expect(fromLine({ discord_name: '' })).toBe('From someone in Discord')
    expect(fromLine({})).toBe('From someone in Discord')
  })

  it('the delete day is the server\'s date, with the year when it is not this year', () => {
    expect(deleteDay({ delete_on: '2026-06-21' }, 2026)).toBe('June 21')
    expect(deleteDay({ delete_on: '2027-06-21' }, 2026)).toBe('June 21, 2027')
    expect(deleteDay({ delete_on: '2027-06-21 03:00:00' }, 2026)).toBe('June 21, 2027')
    expect(deleteDay({ delete_on: null }, 2026)).toBe('')
    expect(deleteDay({}, 2026)).toBe('')
    expect(keepLine({ status: 'handled', marked_at: at(2 * DAY), delete_on: '2027-06-21' }, NOW)).toBe('Marked 2 days ago. Deleted on June 21, 2027.')
    expect(keepLine({ status: 'no_reply', marked_at: at(2 * DAY), delete_on: '2026-12-30' }, NOW)).toBe('Marked 2 days ago. Deleted on December 30.')
    expect(keepLine({ status: 'new', delete_on: '2027-12-22' }, NOW)).toBe('Not marked. Deleted on December 22, 2027.')
    expect(keepLine({ status: 'new', delete_on: null }, NOW)).toBe('')
  })

  it('the prefill is the number and nothing else, whatever else the row holds', () => {
    expect(prefillFor({ public_no: 1043, words: 'their own words', discord_name: 'Marek' })).toBe('From Discord report 1043: ')
    expect(prefillFor({ words: 'their own words' })).toBe('From a Discord report: ')
  })

  it('links only ever go to discord.com', () => {
    expect(discordLinks({ user_url: 'https://discord.com/users/1', channel_url: 'https://discord.com/channels/2/3' }))
      .toEqual({ person: 'https://discord.com/users/1', channel: 'https://discord.com/channels/2/3' })
    expect(discordLinks({ user_url: 'https://evil.example/users/1', channel_url: 'javascript:alert(1)', discord_user_id: '11122233344455566' }))
      .toEqual({ person: 'https://discord.com/users/11122233344455566', channel: '' })
    expect(discordLinks({ user_url: 'http://discord.com.evil.example/x', discord_user_id: 'abc' })).toEqual({ person: '', channel: '' })
    expect(discordLinks({})).toEqual({ person: '', channel: '' })
  })

  it('rows: each once, in the server\'s order, and only things that are rows', () => {
    expect(cleanReports({ reports: [{ id: 'a', words: 'x' }, null, { id: 'a', words: 'again' }, { words: 'no id' }, { id: 5 }] }))
      .toEqual([{ id: 'a', words: 'x' }, { id: '5', words: '' }])
    expect(cleanReports(null)).toEqual([])
    expect(cleanReports({ reports: 'nope' })).toEqual([])
  })
})

describe('how it is built', () => {
  it('no word on the card calls these tickets, resolved or in progress, and there are no long dashes', () => {
    const copy = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/discordReportsCopy.js'), 'utf8')
    const strings = Array.from(copy.matchAll(/'([^'\n]*)'/g)).map((m) => m[1]).filter((t) => /[A-Za-z]{3}/.test(t) && !t.startsWith('.') && !t.startsWith('http'))
    expect(strings.length).toBeGreaterThan(20)
    for (const t of strings) {
      expect(t).not.toMatch(/ticket|resolved|in progress/i)
      expect(t).not.toMatch(/[—–]/)
    }
  })

  it('no green and no gold beyond the chosen tab; breakpoints are 640 and 1024 only', () => {
    expect(CSS).not.toMatch(/--set-good|--gain|#3fbf9a/i)
    expect((CSS.match(/--ut-gold/g) || []).length).toBe(1)
    expect(CSS).toMatch(/\.filterOn\s*\{[^}]*--ut-gold/)
    const widths = Array.from(CSS.matchAll(/@media[^{]*?(?:max|min)-width:\s*(\d+)px/g)).map((m) => Number(m[1]))
    expect(Array.from(new Set(widths)).sort((a, b) => a - b)).toEqual([640, 1024])
  })

  it('every control is a 44 px target at 1024 and narrower', () => {
    const at = CSS.indexOf('@media (max-width: 1024px)')
    const block = CSS.slice(at, CSS.indexOf('@media (max-width: 640px)'))
    expect(block).toMatch(/\.btn, \.quiet, \.filter\s*\{[^}]*min-height:\s*var\(--tap-min, 44px\)/)
    expect(block).toMatch(/\.link, \.linkBtn\s*\{[^}]*min-height:\s*var\(--tap-min, 44px\)/)
  })

  it('listens for no key at the document, never tests the user agent, and posts only on a press', () => {
    expect(SRC).not.toMatch(/addEventListener\(\s*['"]key/)
    expect(SRC).not.toMatch(/userAgent|iPhone|iPad|Android/)
    // the one write in the file is the mark, and it is called only from a button's press
    expect((SRC.match(/method:\s*'POST'/g) || []).length).toBe(1)
    expect((SRC.match(/\bmark\(/g) || []).length).toBe(2)                // its definition and the one call, in onMark
    expect(SRC).toMatch(/onClick=\{\(\) => onMark\(report, 'no_reply'\)\}/)
  })
})
