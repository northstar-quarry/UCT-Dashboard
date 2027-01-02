// Letters typed on a day's page that found no editor: kept on this device until the server has said yes, sent once, and only by the member
// who typed them. What the card does with them is in components/calendar/DayNote.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { leaveWords, notThereYet, sendAllWords, sendWords, takeWords, watchWords, wordsLeft, wordsOnTheWay } from './dayWords'
import { setCurrentAccountId } from './offline/currentAccount'

const DAY = '2026-12-30'
const KEY = `uct.j2.dayWords.m1.${DAY}`
let sent, answer
beforeEach(() => {
  localStorage.clear()
  setCurrentAccountId('m1')
  sent = []
  answer = async () => ({ ok: true })
  vi.stubGlobal('fetch', vi.fn((url, init) => { sent.push([url, JSON.parse(init.body).text]); return answer() }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setCurrentAccountId(null) })

it.each([
  ['nothing waits there', 'Sold half', undefined, 'Sold half'],
  ['all of them are there', 'Sold half\n\nStop to 182.50', ['An older line', 'Sold half', 'Stop to 182.50'], ''],
  ['more was typed behind them', 'Sold half\nStop to 182.50', ['Sold half'], 'Stop to 182.50'],
  ['the same line stands further up: said again', 'Sold half', ['Sold half', 'Stop to 182.50'], 'Sold half'],
  ['spaces at the ends', '  Sold half ', ['Sold half'], ''],
])('the words of this device that the server does not have yet: %s', (_what, words, waiting, left) => {
  expect(notThereYet(words, waiting)).toBe(left)
})

describe('words that are left behind', () => {
  it('stand on the device before the request is out, and are gone once the server has them', async () => {
    let stored = null
    answer = async () => { stored = localStorage.getItem(KEY); return { ok: true } }
    const there = leaveWords('m1', DAY, 'Sold half\n\nStop to 182.50')
    expect(wordsOnTheWay('m1', DAY)).toBe(true)
    expect(await there).toBe(true)
    expect(stored).toBe('Sold half\n\nStop to 182.50')
    expect(sent).toEqual([[`/api/j2/calendar/day/${DAY}/words`, 'Sold half\n\nStop to 182.50']])
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', keepalive: true, credentials: 'include' })
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(wordsOnTheWay('m1', DAY)).toBe(false)
  })

  it.each([
    ['without a connection', async () => { throw new TypeError('Failed to fetch') }],
    ['after a server error', async () => ({ ok: false, status: 500 })],
  ])('stay there %s, and go with the next try', async (_why, failing) => {
    answer = failing
    expect(await leaveWords('m1', DAY, 'Sold half')).toBe(false)
    expect(wordsLeft('m1', DAY)).toBe('Sold half')
    answer = async () => ({ ok: true })
    expect(await sendAllWords('m1')).toEqual([DAY])
    expect(wordsLeft('m1', DAY)).toBe('')
    expect(sent).toHaveLength(2)
  })

  it('what could not be sent stays when more is left behind', async () => {
    answer = async () => { throw new TypeError('Failed to fetch') }
    await leaveWords('m1', DAY, 'Sold half')
    await leaveWords('m1', DAY, 'Stop to 182.50')
    expect(wordsLeft('m1', DAY)).toBe('Sold half\nStop to 182.50')
  })

  it('more words left while the first are on their way are sent after them, each once', async () => {
    let free
    answer = () => new Promise((r) => { free = () => r({ ok: true }) })
    const first = leaveWords('m1', DAY, 'one')
    const second = leaveWords('m1', DAY, 'two')
    expect(sent.map(([, text]) => text)).toEqual(['one'])                      // one request at a time for a day
    answer = async () => ({ ok: true })
    free()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(sent.map(([, text]) => text)).toEqual(['one', 'two'])
    expect(wordsLeft('m1', DAY)).toBe('')
  })

  it('a request that never comes right is not asked again and again', async () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {})     // the words cannot be taken off the device
    await leaveWords('m1', DAY, 'Sold half')
    expect(sent).toHaveLength(1)
  })

  it('are held by the page where the browser stores nothing', async () => {
    answer = async () => ({ ok: false, status: 503 })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    await leaveWords('m1', DAY, 'Sold half')
    expect(localStorage.length).toBe(0)
    expect(wordsLeft('m1', DAY)).toBe('Sold half')
    answer = async () => ({ ok: true })
    expect(await sendAllWords('m1')).toEqual([DAY])
    expect(wordsLeft('m1', DAY)).toBe('')
  })

  it('tell the page that shows them at every change, until it is gone', async () => {
    const seen = vi.fn()
    const off = watchWords(seen)
    answer = async () => ({ ok: false, status: 500 })
    await leaveWords('m1', DAY, 'Sold half')
    expect(seen).toHaveBeenCalled()
    seen.mockClear()
    takeWords('m1', DAY)
    expect(seen).toHaveBeenCalledTimes(1)
    off()
    await leaveWords('m1', DAY, 'Sold half')
    expect(seen).toHaveBeenCalledTimes(1)
  })
})

describe('taking them back into the field', () => {
  it('takes them off the device, so they are not sent as well', async () => {
    answer = async () => ({ ok: false, status: 500 })
    await leaveWords('m1', DAY, 'Sold half')
    expect(takeWords('m1', DAY)).toBe('Sold half')
    expect(wordsLeft('m1', DAY)).toBe('')
    expect(await sendAllWords('m1')).toEqual([])
    expect(takeWords('m1', DAY)).toBe('')
  })

  it('leaves what is on its way: else it stood in the note and under it', async () => {
    let free
    answer = () => new Promise((r) => { free = () => r({ ok: true }) })
    const there = leaveWords('m1', DAY, 'Sold half')
    expect(takeWords('m1', DAY)).toBe('')
    free()
    expect(await there).toBe(true)
  })
})

describe('⛔ whose words they are', () => {
  it('another member\'s are not sent, not listed and not read', async () => {
    localStorage.setItem(`uct.j2.dayWords.m2.${DAY}`, 'Not mine')
    expect(wordsLeft('m1', DAY)).toBe('')
    expect(await sendAllWords('m1')).toEqual([])
    expect(sent).toEqual([])
  })

  it('a page whose member has signed out sends nothing and keeps the words', async () => {
    setCurrentAccountId('m2')
    expect(await leaveWords('m1', DAY, 'Sold half')).toBe(false)
    expect(await sendWords('m1', DAY)).toBe(false)
    expect(sent).toEqual([])
    expect(localStorage.getItem(KEY)).toBe('Sold half')
  })

  it('a member whose id begins like another\'s does not get the other\'s days', async () => {
    localStorage.setItem(`uct.j2.dayWords.m12.${DAY}`, 'Not mine')
    expect(await sendAllWords('m1')).toEqual([])
    expect(sent).toEqual([])
  })
})
