// The report's text box and what stands under Send (2026-12-26): the box grows with the words, a quiet counter for
// the last 200 characters, one sentence about when we reply (the Support page's own), and what a send says when the
// member turns out to be signed out.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import { SUPPORT_MESSAGE_MAX } from '../../lib/supportLimits'
import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { COUNT_FROM, charsLeft, charsLeftSpoken } from './reportCopy'
import { getDraft, resetDrafts, setDraft } from './reportDraft'
import { REPLY_TIME_URL, resetReplyTime, setReplyTime } from './replyTime'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (name) => fs.readFileSync(path.join(HERE, name), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const STANDING = 'We read every one. We reply within one business day.'
const SIGNED_OUT = 'You are signed out. Sign in again, then press Send. Your words are kept.'
const FULL = 'No room left. Send this, then add the rest in a reply.'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = () => json({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
/** Words that leave `left` characters of room. */
const leaving = (left) => 'x'.repeat(SUPPORT_MESSAGE_MAX - left)
const count = () => document.querySelector('[data-report-count]')
const spoken = () => document.querySelector('[data-report-count-said]').textContent
const promises = () => [...document.querySelectorAll('[data-report-promise]')].map((el) => el.textContent)
const posts = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPORTS_URL)
const asks = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPLY_TIME_URL)
/** The server: the report route, and the reply-time route as `replyTime` answers it. */
function server({ words = () => sent(), replyTime = () => json({ median_minutes: null, sample: 0 }) } = {}) {
  globalThis.fetch = vi.fn(async (url) => (url === REPLY_TIME_URL ? replyTime() : words()))
}

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  setReplyTime(null)
  wide()
  window.history.pushState({}, '', '/charts')
  server()
})
afterEach(() => {
  cleanup()
  restoreWindow()
  resetReplyTime()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('the counter', () => {
  it('is not there while there is room: it shows for the last 200 characters only, quiet and in the box\'s corner', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(box().maxLength).toBe(SUPPORT_MESSAGE_MAX)
    type(leaving(COUNT_FROM + 1))
    expect(count()).toBeNull()
    expect(box().hasAttribute('data-counting')).toBe(false)
    type(leaving(COUNT_FROM))
    expect(count().textContent).toBe('200 left')
    expect(box().hasAttribute('data-counting')).toBe(true)       // the last line of the words stays clear of it
    type(leaving(120))
    expect(count().textContent).toBe('120 left')
    type(leaving(COUNT_FROM + 30))
    expect(count()).toBeNull()                                   // deleted back out of the last stretch: it goes
  })

  it('⛔ a screen reader hears it once as it appears and once at 0: never on every key', () => {
    render(<ReportPanel onClose={() => {}} />)
    const line = document.querySelector('[data-report-count-said]')
    expect(line.getAttribute('role')).toBe('status')             // polite, and there before it has anything to say
    expect(spoken()).toBe('')
    type(leaving(COUNT_FROM))
    expect(spoken()).toBe('200 characters left')
    expect(count().getAttribute('aria-hidden')).toBe('true')     // the number on screen is for the eye: it changes per key
    type(leaving(199))
    type(leaving(120))
    type(leaving(1))
    expect(count().textContent).toBe('1 left')
    expect(spoken()).toBe('200 characters left')
    type(leaving(0))
    expect(count().textContent).toBe('0 left')
    expect(count().hasAttribute('data-full')).toBe(true)
    expect(spoken()).toBe(FULL)
    expect(document.querySelector('[data-report-count-said]')).toBe(line)
  })

  it('room made again after 0 is not announced; reaching 0 again is', () => {
    render(<ReportPanel onClose={() => {}} />)
    type(leaving(0))
    expect(spoken()).toBe(FULL)
    type(leaving(12))
    expect(count().textContent).toBe('12 left')
    expect(count().hasAttribute('data-full')).toBe(false)
    expect(spoken()).toBe('')
    type(leaving(0))
    expect(spoken()).toBe(FULL)
  })

  it('leaving the last stretch clears what was said, so coming back to it is said again', () => {
    render(<ReportPanel onClose={() => {}} />)
    type(leaving(150))
    expect(spoken()).toBe('150 characters left')
    type('short again')
    expect(spoken()).toBe('')
    type(leaving(80))
    expect(spoken()).toBe('80 characters left')
  })

  it('a draft that opens inside the last stretch shows it and says it, in the sheet too', () => {
    narrow()
    setDraft('problem', leaving(10), '')
    render(<ReportPanel onClose={() => {}} />)
    expect(count().textContent).toBe('10 left')
    expect(spoken()).toBe('10 characters left')
  })

  it('the words are plain, and one character is one character', () => {
    expect(charsLeft(120)).toBe('120 left')
    expect(charsLeft(-3)).toBe('0 left')
    expect(charsLeftSpoken(1)).toBe('1 character left')
    expect(charsLeftSpoken(2)).toBe('2 characters left')
  })

  it('the box is still told how much it holds, so typing stops at the server\'s limit', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(box().getAttribute('maxlength')).toBe(String(SUPPORT_MESSAGE_MAX))
  })
})

describe('the stylesheet: the box grows, and nothing jumps', () => {
  const CSS = read('ReportPanel.module.css')
  const rule = (selector) => CSS.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')} \\{[^}]*\\}`))?.[0] || ''
  const block = (head, from = 0) => {
    const at = CSS.indexOf(head, from)
    if (at === -1) return ''
    let depth = 0
    for (let i = CSS.indexOf('{', at); i < CSS.length; i += 1) {
      if (CSS[i] === '{') depth += 1
      if (CSS[i] === '}') { depth -= 1; if (depth === 0) return CSS.slice(at, i + 1) }
    }
    return ''
  }

  it('from four lines up to a cap, by the stylesheet alone where the browser can; then it scrolls inside itself', () => {
    const text = rule('.text')
    expect(text).toMatch(/min-height: 116px;/)
    expect(text).toMatch(/max-height: min\(276px, 38vh\);\s*max-height: min\(276px, 38dvh\);/)   // never taller than a share of the window
    expect(text).toMatch(/field-sizing: content;/)
    expect(text).toMatch(/resize: none;/)
    expect(text).not.toMatch(/transition|animation/)             // it does not ease to its new height: it is simply that tall
  })

  it('on a touch screen the cap leaves Send above a soft keyboard', () => {
    const touch = block('@media (max-width: 1024px)')
    expect(touch).toMatch(/\.text \{ font-size: 16px; \}/)
    expect(touch).toMatch(/\.text \{ min-height: 120px; max-height: clamp\(120px, calc\(var\(--vvh, 100dvh\) - 250px\), 240px\); \}/)
  })

  it('the counter and the drop line take no room: they stand over the foot of the box', () => {
    expect(CSS).toMatch(/\.boxNotes \{ position: relative; flex: none; height: 0; margin-top: -12px; pointer-events: none; \}/)
    expect(rule('.scroll')).toMatch(/gap: 12px;/)                 // what the -12px takes back
    expect(rule('.stack')).toMatch(/gap: 12px;/)
    expect(CSS).toMatch(/\.count, \.dropLine \{\s*position: absolute;/)
    expect(CSS).toMatch(/\.text\[data-counting\] \{ padding-bottom: 30px; \}/)
    expect(CSS).toMatch(/\.scroll > \.boxNotes \{ flex: none; box-sizing: border-box; width: calc\(var\(--report-w\) - 42px\); \}/)
    for (const name of ['.count', '.dropLine', '.boxNotes']) expect(rule(name), name).not.toMatch(/transition|animation/)
  })

  it('a file over the panel draws a quiet outline inside its edge, on the card and on the sheet', () => {
    expect(CSS).toMatch(/\.card\[data-report-drop\], \.sheet\.sheet\[data-report-drop\] \{ outline: 2px solid var\(--signature-dim\); outline-offset: -2px; \}/)
  })

  it('a press is answered where nothing hovers, with a colour and nothing that moves', () => {
    const pressed = [
      /\.foldSummary:active \{ background: var\(--signature-sel\); \}/,
      /\.kind:active:not\(\[aria-disabled="true"\]\) \{ color: var\(--signature-bright\); \}/,
      /\.suggestToggle:active \{ background: var\(--signature-raised\); color: var\(--signature-bright\); \}/,
      /\.suggestHide:active \{ background: var\(--signature-sel\); color: var\(--signature-bright\); \}/,
      /\.suggestQ:active \{ background: var\(--signature-raised\); color: var\(--signature-bright\); \}/,
    ]
    for (const re of pressed) expect(CSS).toMatch(re)
    const row = read('PictureRow.module.css')
    expect(row).toMatch(/\.add:active:not\(\[aria-disabled="true"\]\), \.quiet:active \{ background: var\(--signature-sel\); color: var\(--signature-bright\); \}/)
    expect(row).toMatch(/\.textBtn:active \{ background: var\(--signature-raised\); color: var\(--signature-bright\); \}/)
    // no pressed state scales, slides or animates
    for (const css of [CSS, row]) {
      const active = [...css.matchAll(/[^{}]*:active[^{]*\{([^}]*)\}/g)].map((m) => m[1])
      expect(active.length).toBeGreaterThan(1)
      for (const body of active) expect(body).not.toMatch(/transform|animation|transition/)
    }
    // and the two that ease their colour stand still for a member who asked for less motion
    const second = CSS.indexOf('@media (prefers-reduced-motion: reduce)', CSS.indexOf('@media (prefers-reduced-motion: reduce)') + 1)
    expect(block('@media (prefers-reduced-motion: reduce)')).toMatch(/\.send, \.btn, \.btnBright, \.close \{ transition: none; \}/)
    expect(block('@media (prefers-reduced-motion: reduce)', second)).toMatch(/\.back, \.kind \{ transition: none; \}/)
  })
})

describe('one sentence about when we reply', () => {
  beforeEach(() => { resetReplyTime() })

  it('⛔ nothing is asked for until a panel opens', async () => {
    await act(async () => { await Promise.resolve() })
    expect(asks()).toEqual([])
    render(<ReportPanel onClose={() => {}} />)
    await waitFor(() => expect(asks()).toEqual([[REPLY_TIME_URL]]))      // the Support page's own route, asked plainly
  })

  it('with a measured figure it is the Support page\'s sentence, under Send and on the receipt', async () => {
    server({ replyTime: () => json({ median_minutes: 170, sample: 12 }) })
    render(<ReportPanel onClose={() => {}} />)
    expect(promises()).toEqual([STANDING])                               // until the figure is in, the standing promise
    await waitFor(() => expect(promises()).toEqual(['We read every one. We usually reply in about 3 hours.']))
    type('The chart froze when I changed the timeframe.')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    const receipt = document.querySelector('[data-report-receipt]')
    expect(within(receipt).getByText('We read every one. We usually reply in about 3 hours.')).toBeTruthy()
    expect(promises()).toHaveLength(1)
  })

  it.each([
    ['the request fails', async () => { throw new TypeError('Failed to fetch') }],
    ['the server is from before the figure existed', async () => json({ detail: 'Not found' }, 404)],
    ['too few conversations have been answered to quote one', async () => json({ median_minutes: 20, sample: 2 })],
  ])('the standing promise stands when %s, and nothing says it could not be found out', async (_name, replyTime) => {
    server({ replyTime })
    render(<ReportPanel onClose={() => {}} />)
    await waitFor(() => expect(asks()).toHaveLength(1))
    await act(async () => { await new Promise((r) => { setTimeout(r, 5) }) })
    expect(promises()).toEqual([STANDING])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('it is asked for once for as long as the page is loaded: the next panel reads what the first learned', async () => {
    server({ replyTime: () => json({ median_minutes: 45, sample: 30 }) })
    const first = render(<ReportPanel onClose={() => {}} />)
    await waitFor(() => expect(promises()).toEqual(['We read every one. We usually reply in under an hour.']))
    first.unmount()
    render(<ReportPanel kind="idea" onClose={() => {}} />)
    expect(promises()).toEqual(['We read every one. We usually reply in under an hour.'])   // at once: no flash of the other sentence
    await act(async () => { await new Promise((r) => { setTimeout(r, 5) }) })
    expect(asks()).toHaveLength(1)
  })

  it('the old sentence is nowhere', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(screen.queryByText('We read every one and reply within one business day.')).toBeNull()
    expect(read('reportCopy.js')).not.toMatch(/export const REPLY_PROMISE\b/)
  })
})

describe('sending while signed out (401)', () => {
  it.each([['the desktop card', () => wide()], ['the phone sheet', () => narrow()]])('%s: it says so instead of "It didn’t send", and the words stay in the box and as a draft', async (_name, shape) => {
    shape()
    server({ words: () => json({ detail: 'Not authenticated' }, 401) })
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(SIGNED_OUT)
    expect(screen.queryByText('It didn’t send. Your words are still here. Try again.')).toBeNull()
    expect(box().value).toBe('My words must survive')
    expect(box().readOnly).toBe(false)
    expect(getDraft('problem').text).toBe('My words must survive')
    expect(document.activeElement).toBe(box())
    expect(posts()).toHaveLength(1)                                      // said once: it is not tried again by itself
  })

  it('signed in again (in another tab), the same press sends it', async () => {
    let signedIn = false
    server({ words: () => (signedIn ? sent() : json({ detail: 'Not authenticated' }, 401)) })
    render(<ReportPanel onClose={() => {}} />)
    type('My words must survive')
    fireEvent.click(send())
    await screen.findByRole('alert')
    signedIn = true
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(within(document.querySelector('[data-report-receipt]')).getByText('My words must survive')).toBeTruthy()
    expect(posts()).toHaveLength(2)
    expect(JSON.parse(posts()[0][1].body).token).toBe(JSON.parse(posts()[1][1].body).token)   // one report, not two
  })
})
