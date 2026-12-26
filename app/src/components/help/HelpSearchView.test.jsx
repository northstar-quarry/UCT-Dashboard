// "Search help" inside the Help menu (2026-12-26): a box, the Support page's own Quick Answers that match (each
// opens in place), and a foot that turns what was typed into a question for the team. Matched in the browser.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HELP_SEARCH_HREF } from '../helpAnchors'

const ans = vi.hoisted(() => ({ list: null, loads: 0, here: [] }))
vi.mock('./helpAnswers', () => ({
  loadAnswers: () => { ans.loads += 1; return Promise.resolve(ans.list) },
  answersForPath: (list, pathname) => (list ? ans.here.map((id) => list.find((f) => f.id === id)).filter(Boolean).map((f) => ({ ...f, _for: pathname })) : []),
  voteHelpful: () => {},
}))

import HelpSearchView from './HelpSearchView'

const FAQS = [
  { id: 'chart-blank', topic: 'charts', q: 'My chart is blank or not loading', keywords: 'chart empty frozen', a: 'Reload the page.' },
  { id: 'chart-draw', topic: 'charts', q: 'Drawing on a chart', keywords: 'chart trendline tools', a: <p>Pick a tool, then see <a href="/charts">Charts</a>.</p> },
  { id: 'watchlist', topic: 'lists', q: 'Where are my watchlists?', keywords: 'watchlist flagged', a: 'On the Charts page.' },
  { id: 'billing', topic: 'billing', q: 'How do I change my card?', keywords: 'billing payment card', a: 'Open Settings, then Billing.' },
]
const input = () => screen.getByRole('searchbox', { name: 'Search the help answers' })
const type = (text) => fireEvent.change(input(), { target: { value: text } })
const rows = () => [...document.querySelectorAll('[data-help-answer]')].map((el) => el.getAttribute('data-help-answer'))
const loaded = () => waitFor(() => expect(screen.getByRole('region', { name: 'Search help' }).hasAttribute('aria-busy')).toBe(false))
const view = (props = {}) => render(<HelpSearchView pathname="/charts" {...props} />)

beforeEach(() => { ans.list = FAQS; ans.loads = 0; ans.here = [] })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('arriving', () => {
  it('focus is in the box: the member came here to type', async () => {
    view()
    expect(document.activeElement).toBe(input())
    await loaded()
  })

  it('a heading names it, with a way back to the rows; the close button is the bottom sheet’s only', async () => {
    const onBack = vi.fn()
    const first = view({ onBack })
    expect(screen.getByRole('heading', { name: 'Search help' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Help' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    await loaded()
    first.unmount()
    const onClose = vi.fn()
    view({ onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    await loaded()
  })

  it('before anything is typed: the answers about the page the member is on', async () => {
    ans.here = ['chart-blank', 'chart-draw']
    view()
    await loaded()
    expect(screen.getByText('About this page')).toBeTruthy()
    expect(rows()).toEqual(['chart-blank', 'chart-draw'])
  })

  it('a page with no answers of its own gets a hint of what to type', async () => {
    view({ pathname: '/settings' })
    await loaded()
    expect(screen.getByText('Type a word or two, like chart, alert or billing.')).toBeTruthy()
    expect(rows()).toEqual([])
  })
})

describe('searching', () => {
  it('starts at three letters, and matches the start of a word the member is still typing', async () => {
    ans.here = ['billing']
    view()
    await loaded()
    type('wa')
    expect(rows()).toEqual(['billing'])                   // still the page’s own
    type('wat')
    expect(rows()).toEqual(['watchlist'])
    expect(screen.queryByText('About this page')).toBeNull()
  })

  it('small words alone ("how do I") are not a search yet: the page’s own answers stay, and nothing says "no answer"', async () => {
    ans.here = ['billing']
    view()
    await loaded()
    type('how do I')
    expect(rows()).toEqual(['billing'])
    expect(document.querySelector('[data-help-search-none]')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')
    type('how do I change my card')
    expect(rows()).toContain('billing')
    expect(screen.queryByText('About this page')).toBeNull()
  })

  it('says how many answers there are, politely, as they change', async () => {
    view()
    await loaded()
    const said = () => screen.getByRole('status').textContent
    expect(said()).toBe('')
    type('chart')
    expect(said()).toBe('2 answers')
    type('billing')
    expect(said()).toBe('1 answer')
  })

  it('nothing found says so, in the list and to a screen reader', async () => {
    view()
    await loaded()
    type('zebra')
    expect(document.querySelector('[data-help-search-none]').textContent).toBe('No answer for that yet.')
    expect(screen.getByRole('status').textContent).toBe('No answer for that yet.')
    expect(rows()).toEqual([])
  })

  it('an answer opens in place; typing again closes it', async () => {
    view()
    await loaded()
    type('billing')
    const row = screen.getByRole('button', { name: 'How do I change my card?' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Open Settings, then Billing.')).toBeTruthy()
    fireEvent.click(row)
    expect(screen.queryByText('Open Settings, then Billing.')).toBeNull()
    fireEvent.click(row)
    type('billing card')
    expect(screen.queryByText('Open Settings, then Billing.')).toBeNull()
  })

  it('Down and Up walk from the box through the answers and back', async () => {
    view()
    await loaded()
    type('chart')
    const [first, second] = [...document.querySelectorAll('[data-help-answer]')]
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'ArrowDown' })       // the last one: nowhere further
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'ArrowUp' })
    fireEvent.keyDown(first, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(input())
  })

  it('nothing typed is sent anywhere', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}'))
    view()
    await loaded()
    type('billing card')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})

describe('the ways out', () => {
  it('"Ask a question" carries what was typed to the team’s form', async () => {
    const onAsk = vi.fn()
    view({ onAsk })
    await loaded()
    expect(screen.getByText('Not what you need?')).toBeTruthy()
    type('  how do I export my trades  ')
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question' }))
    expect(onAsk).toHaveBeenCalledWith('how do I export my trades')
  })

  it('with nothing typed it still asks, with no words', async () => {
    const onAsk = vi.fn()
    view({ onAsk })
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question' }))
    expect(onAsk).toHaveBeenCalledWith('')
  })

  it('"See every answer on the Support page" goes there through the menu; a new tab is the member’s own', async () => {
    const onGo = vi.fn()
    view({ onGo })
    await loaded()
    const link = screen.getByRole('link', { name: 'See every answer on the Support page' })
    expect(link.getAttribute('href')).toBe(HELP_SEARCH_HREF)
    link.addEventListener('click', (e) => e.preventDefault())
    fireEvent.click(link, { metaKey: true })
    expect(onGo).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(onGo).toHaveBeenCalledWith(HELP_SEARCH_HREF)
  })

  it('a link inside an answer goes to its page, and the menu closes behind it', async () => {
    const onLeave = vi.fn()
    view({ onLeave })
    await loaded()
    type('drawing')
    fireEvent.click(screen.getByRole('button', { name: 'Drawing on a chart' }))
    const link = screen.getByRole('link', { name: 'Charts' })
    link.addEventListener('click', (e) => e.preventDefault())
    fireEvent.click(link)
    expect(onLeave).toHaveBeenCalledTimes(1)
    // a press on the answer’s words is not leaving
    fireEvent.click(screen.getByText(/Pick a tool/))
    expect(onLeave).toHaveBeenCalledTimes(1)
  })
})

describe('when the answers cannot load', () => {
  it('says so, with "Try again", which loads them', async () => {
    ans.list = null
    view()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('We couldn’t load the answers.')
    ans.list = FAQS
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await loaded()
    expect(screen.queryByRole('alert')).toBeNull()
    type('billing')
    expect(rows()).toEqual(['billing'])
    expect(ans.loads).toBe(2)
  })

  it('"Ask a question" still works', async () => {
    ans.list = null
    const onAsk = vi.fn()
    view({ onAsk })
    await screen.findByRole('alert')
    type('my question')
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question' }))
    expect(onAsk).toHaveBeenCalledWith('my question')
  })
})
