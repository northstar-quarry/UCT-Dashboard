// The report panel when a chart menu reported a bar (Release 4 spec B4, B6, C7): the bar block directly above the
// text box in every layout, the placeholder, what the text box is described by, the "Bar" row of "What we send", and
// the bar in what is posted. And the rule Release 3's review left: what the panel holds survives the window crossing
// 1024 px, in both directions (the card becomes a sheet and the rows are mounted again).
// The sentences are the fixture's own (docs/test-data/bar-report-words.json), so the panel, lib/barWords.js and the
// server's twin are held to one file.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { provideReportContext } from '../feedbackDoor'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import { BAR_COPY } from '../../lib/barWords'
import ReportPanel, { REPORTS_URL } from './ReportPanel'
import { resetDrafts } from './reportDraft'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

function repoFile(...parts) {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    const at = path.join(dir, ...parts)
    if (fs.existsSync(at)) return at
    dir = path.dirname(dir)
  }
  throw new Error(`ReportPanel.bar.test: ${parts.join('/')} not found from ${process.cwd()}`)
}
const FIXTURE = JSON.parse(fs.readFileSync(repoFile('docs', 'test-data', 'bar-report-words.json'), 'utf8'))
const NOW = Date.parse(FIXTURE.now)
const rowOf = (test) => {
  const found = FIXTURE.sentences.find((s) => test(s.bar))
  if (!found) throw new Error('ReportPanel.bar.test: the fixture lost a row this file reads')
  return found
}
/** The 5 minute bar of spec B4: under the pointer, finished, plain candles, extended hours on. */
const FIVE = rowOf((b) => b.sym === 'NVDA' && b.tf === '5' && b.start === '2026-12-22T15:30:00Z')
/** An hourly bar the member last held on, with Heikin-Ashi on. */
const HELD = rowOf((b) => b.pick === 'held' && b.ha === true)
/** A line chart's bar: the close only. */
const LINE = rowOf((b) => b.style === 'line' && !('o' in b))

const PROBLEM_PLACEHOLDER = 'What went wrong? A few words is enough.'
const BAR_PLACEHOLDER = 'What looks wrong with this bar?'
const TOO_SHORT = 'Write a few words first.'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = () => json({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const posts = () => globalThis.fetch.mock.calls.filter((c) => c[0] === REPORTS_URL)
const bodyOf = (call) => JSON.parse(call[1].body)
const box = () => screen.getByRole('textbox')
const send = () => screen.getByRole('button', { name: /^Send/ })
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const block = () => document.querySelector('[data-report-bar]')
const lines = () => [...block().querySelectorAll('p')].map((p) => p.textContent)
const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
const inSheet = () => !!block().closest('[data-sheet-panel]')
const inCard = () => !!block().closest('[data-report-card]')
/** The elements the text box says it is described by, in order. */
const describers = () => (box().getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id))
const openFold = () => fireEvent.click(screen.getByRole('button', { name: /^What we send/ }))
const foldLabels = () => screen.getAllByRole('term').map((t) => t.textContent)
const foldValue = (label) => {
  const term = screen.getAllByRole('term').find((t) => t.textContent === label)
  return term ? term.nextElementSibling.textContent : null
}
const open = (bar, props = {}) => render(<ReportPanel kind="problem" context={bar ? { bar } : null} onClose={() => {}} {...props} />)
const releases = []

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
  // the fixture's clock: "this year" is the year its sentences were written in
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  globalThis.fetch = vi.fn(async () => sent())
})
afterEach(() => {
  cleanup()
  while (releases.length) releases.pop()()
  setPlaceDetail(null)
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('the bar block: which bar, and its values as the chart drew them', () => {
  it('CONTROL: the rows this file reads are the ones it says they are', () => {
    expect(FIVE.sentence).toBe('Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M.')
    expect(FIVE.bar).toMatchObject({ pick: 'pointed', forming: false, ha: false })
    expect(HELD.bar).toMatchObject({ pick: 'held', forming: false, ha: true })
    expect(LINE.sentence).toBe('Bar: NVDA, Daily, Dec 22, 2026. Close 134.55, Volume 48.3M.')
  })

  it('a bar under the pointer, finished, plain candles: the sentence alone', () => {
    open(FIVE.bar)
    expect(lines()).toEqual([FIVE.sentence])
  })

  it('a line chart: the close only', () => {
    open(LINE.bar)
    expect(lines()).toEqual([LINE.sentence])
  })

  it.each([
    ['held', 'This is the bar you last held on.'],
    ['nearest', 'This is the bar nearest to where you opened the menu.'],
    ['newest', 'This is the newest bar on the chart. To report a different bar, hold on it first, then open the menu.'],
  ])('pick %s: one more line says which bar it is', (pick, words) => {
    open({ ...FIVE.bar, pick })
    expect(lines()).toEqual([FIVE.sentence, words])
  })

  it('every note that applies, each on its own line, in order: which bar, still forming, Heikin-Ashi', () => {
    open({ ...HELD.bar, forming: true })
    expect(lines()).toEqual([
      HELD.sentence,
      'This is the bar you last held on.',
      'This bar was still forming, so its values were changing.',
      'Heikin-Ashi is on, so these are Heikin-Ashi values.',
    ])
  })

  it('the receipt replaces the form, the block with it', async () => {
    open(FIVE.bar)
    type('The high looks too high')
    fireEvent.click(send())
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(block()).toBeNull()
  })
})

describe('directly above the text box, in every layout', () => {
  const directlyAbove = () => {
    const next = block().nextElementSibling
    return next === box() || next.contains(box())
  }

  it('the card: in the part that scrolls, first, then the text box', () => {
    open(FIVE.bar)
    const scroll = document.querySelector('[data-report-scroll]')
    expect(scroll.firstElementChild).toBe(block())
    expect(directlyAbove()).toBe(true)
    expect(before(box(), send())).toBe(true)
  })

  it('the bottom sheet: the bar, the text box, then Send', () => {
    narrow()
    open(FIVE.bar)
    expect(inSheet()).toBe(true)
    expect(document.querySelector('[data-report-form]').firstElementChild).toBe(block())
    expect(directlyAbove()).toBe(true)
    expect(before(box(), send())).toBe(true)
  })

  it('the docked pane: the same order', () => {
    narrow({ dock: true })
    open(FIVE.bar)
    expect(document.querySelector('[data-report-form]').firstElementChild).toBe(block())
    expect(directlyAbove()).toBe(true)
    expect(before(box(), send())).toBe(true)
  })

  it('over another dialog on a wide screen: the context line, the bar, then the text box', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: '5' })
    open(FIVE.bar, { overModal: true })
    const where = screen.getByText('Charts, NVDA, 5m')
    expect(where.nextElementSibling).toBe(block())
    expect(directlyAbove()).toBe(true)
  })
})

describe('the text box of a bar report', () => {
  it('asks about the bar in its placeholder; the title and its own name are the problem kind\'s', () => {
    open(FIVE.bar)
    expect(box().getAttribute('placeholder')).toBe(BAR_PLACEHOLDER)
    expect(BAR_COPY.placeholder).toBe(BAR_PLACEHOLDER)
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    expect(box()).toHaveAccessibleName('What went wrong?')
  })

  it('is described by the bar block', () => {
    open(HELD.bar)
    expect(describers()).toEqual([block()])
    expect(block().id).toBeTruthy()
    expect(box()).toHaveAccessibleDescription(`${HELD.sentence} This is the bar you last held on. Heikin-Ashi is on, so these are Heikin-Ashi values.`)
  })

  it('and by the alert too, after the bar, while an alert shows', () => {
    open(FIVE.bar)
    type('ab')
    fireEvent.click(send())
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(TOO_SHORT)
    expect(describers()).toEqual([block(), alert])
    type('abc')                                   // the line has said its piece: it keeps its room and describes nothing
    expect(describers()).toEqual([block()])
  })

  it('has focus the moment the panel opens, with a bar as without', () => {
    open(FIVE.bar)
    expect(document.activeElement).toBe(box())
  })

  it('a draft wins: the member\'s unsent words are in the box, and the block shows the bar just reported', () => {
    open(FIVE.bar)
    type('The volume looks low')
    cleanup()
    open(LINE.bar)
    expect(box().value).toBe('The volume looks low')
    expect(lines()).toEqual([LINE.sentence])
  })
})

describe('"What we send" says the bar', () => {
  it('one row, "Bar", after Timeframe: the sentence without its lead, then how the chart was set', () => {
    setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: '5' })
    open(FIVE.bar)
    openFold()
    const labels = foldLabels()
    expect(labels.indexOf('Bar')).toBe(labels.indexOf('Timeframe') + 1)
    expect(labels.filter((l) => l === 'Bar')).toHaveLength(1)
    expect(foldValue('Bar')).toBe(
      'NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M. Candles, Heikin-Ashi off, extended hours on, bar finished.',
    )
  })

  it('Heikin-Ashi on, extended hours off, still forming, a line chart', () => {
    open({ ...LINE.bar, ha: true, forming: true })
    openFold()
    expect(foldValue('Bar')).toBe('NVDA, Daily, Dec 22, 2026. Close 134.55, Volume 48.3M. Line, Heikin-Ashi on, extended hours off, still forming.')
  })
})

describe('what is posted', () => {
  it('context.bar is the bar, key for key', async () => {
    open(FIVE.bar)
    type('The high looks too high')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    const body = bodyOf(posts()[0])
    expect(body.kind).toBe('problem')
    expect(body.message).toBe('The high looks too high')
    expect(body.context.bar).toEqual(FIVE.bar)
  })

  it('⛔ only the known keys leave: anything else hung on the bar stays in the browser', async () => {
    open({ ...FIVE.bar, shares: 100, note: 'my size', rows: [{ t: 1, c: 2 }] })
    type('The high looks too high')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(bodyOf(posts()[0]).context.bar).toEqual(FIVE.bar)
  })

  it('⛔ a bar comes from the menu that opened the panel, never from what a page publishes', async () => {
    releases.push(provideReportContext(() => ({ board: 'My board', bar: FIVE.bar })))
    open(null)
    expect(block()).toBeNull()
    type('Something else is wrong')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    const { context } = bodyOf(posts()[0])
    expect(context.board).toBe('My board')        // CONTROL: the page's provider was read
    expect('bar' in context).toBe(false)
  })
})

describe('no bar, no block', () => {
  const plain = async () => {
    expect(block()).toBeNull()
    expect(box().getAttribute('placeholder')).toBe(PROBLEM_PLACEHOLDER)
    expect(box().hasAttribute('aria-describedby')).toBe(false)
    openFold()
    expect(foldLabels()).not.toContain('Bar')
    type('Something is wrong')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect('bar' in bodyOf(posts()[0]).context).toBe(false)
  }

  it('a report opened without one is Release 2\'s panel, word for word', async () => {
    open(null)
    await plain()
  })

  it.each([
    ['another format', { ...FIVE.bar, v: 2 }],
    ['no close', (() => { const { c: _c, ...rest } = FIVE.bar; return rest })()],
    ['a close that is not a number', { ...FIVE.bar, c: '134.55' }],
    ['a symbol that is not one', { ...FIVE.bar, sym: 'NV DA <b>' }],
    ['a start that is not a time', { ...FIVE.bar, start: 'yesterday' }],
    ['an intraday bar with a date for a start', { ...FIVE.bar, start: '2026-12-22' }],
    ['a daily bar with a clock time for a start', { ...LINE.bar, start: '2026-12-22T15:30:00Z' }],
  ])('a bar off its shape (%s) is dropped whole, and the report still goes', async (_name, bar) => {
    open(bar)
    await plain()
  })
})

describe('the look (spec B6): the panel\'s own tokens, tabular figures, the card\'s width', () => {
  const CSS = fs.readFileSync(repoFile('app', 'src', 'components', 'help', 'ReportPanel.module.css'), 'utf8').replace(/\r\n/g, '\n')
  const rule = (selector) => {
    const m = new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`).exec(CSS)
    if (!m) throw new Error(`ReportPanel.module.css has no rule "${selector} {"`)
    return m[1]
  }

  it('the block: a hairline in the outline token, room inside, rounded corners', () => {
    const body = rule('.bar')
    expect(body).toMatch(/border: 1px solid var\(--signature-outline\);/)
    expect(body).toMatch(/padding: 8px 10px;/)
    expect(body).toMatch(/border-radius: 8px;/)
  })

  it('the sentence: the text token, and tabular figures (its numbers line up)', () => {
    const body = rule('.barLine')
    expect(body).toMatch(/color: var\(--signature-text\);/)
    expect(body).toMatch(/font-variant-numeric: tabular-nums;/)
    expect(body).toMatch(/font: 500 13px\/1\.4 var\(--font-sans\);/)
  })

  it('the notes: the dim token, smaller, 4 px under the line above', () => {
    const body = rule('.barNote')
    expect(body).toMatch(/color: var\(--signature-dim\);/)
    expect(body).toMatch(/font: 400 12px\/1\.4 var\(--font-sans\);/)
    expect(body).toMatch(/margin: 4px 0 0;/)
  })

  it('no colour of its own: the three rules use only tokens the panel already uses', () => {
    for (const selector of ['.bar', '.barLine', '.barNote']) {
      const body = rule(selector)
      expect(body, selector).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
      for (const m of body.matchAll(/var\((--[\w-]+)/g)) {
        expect(['--signature-text', '--signature-dim', '--signature-outline', '--font-sans'], `${selector} uses ${m[1]}`).toContain(m[1])
      }
    }
  })

  it('in the card it is as wide as the text box under it: the rule that sizes the card\'s rows names it', () => {
    // its own line, with the same width as the rule above it (which another file's test reads word for word)
    const rows = CSS.split('\n').find((l) => l.includes('.scroll > .text'))
    const line = CSS.split('\n').find((l) => l.startsWith('.scroll > .bar'))
    expect(rows).toContain('width: calc(var(--report-w) - 42px)')
    expect(line).toBe('.scroll > .bar { flex: none; box-sizing: border-box; width: calc(var(--report-w) - 42px); }')
  })

  it('at 1024 px and narrower the two lines are a size up, like the lines around them', () => {
    const touch = CSS.slice(CSS.indexOf('@media (max-width: 1024px) {'), CSS.indexOf('@media (max-width: 640px) {'))
    expect(touch).toMatch(/\.barLine \{ font-size: 14px; \}/)
    expect(touch).toMatch(/\.barNote \{ font-size: 13px; \}/)
  })
})

describe('⛔ the window crosses 1024 px with a bar in the panel (the card and the sheet swap)', () => {
  const NOTES = [HELD.sentence, 'This is the bar you last held on.', 'Heikin-Ashi is on, so these are Heikin-Ashi values.']
  const whole = () => {
    expect(lines()).toEqual(NOTES)
    expect(box().getAttribute('placeholder')).toBe(BAR_PLACEHOLDER)
    expect(describers()).toEqual([block()])
    const next = block().nextElementSibling
    expect(next === box() || next.contains(box())).toBe(true)
  }

  it('1440 to 1000 and back: the same sentence and notes, the words typed, and the bar in what is posted', async () => {
    open(HELD.bar)
    expect(inCard()).toBe(true)
    whole()
    type('The close is not what my broker shows')
    const cardBlock = block()

    flip({ touch: true })                                    // 1000 px: the sheet
    expect(inSheet()).toBe(true)
    expect(block()).not.toBe(cardBlock)                      // the block really was mounted again
    whole()
    expect(box().value).toBe('The close is not what my broker shows')

    flip({ touch: false })                                   // 1440 px again: the card
    expect(inCard()).toBe(true)
    whole()
    expect(box().value).toBe('The close is not what my broker shows')

    openFold()
    expect(foldValue('Bar')).toBe(`${HELD.sentence.replace(/^Bar: /, '')} Candles, Heikin-Ashi on, extended hours off, bar finished.`)
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(bodyOf(posts()[0]).context.bar).toEqual(HELD.bar)
  })

  it('1000 to 1440 and back: a bar reported on the sheet is the one in the card, and the one that is sent', async () => {
    narrow()
    open(HELD.bar)
    expect(inSheet()).toBe(true)
    whole()
    const sheetBlock = block()

    flip({ touch: false })                                   // 1440 px: the card
    expect(inCard()).toBe(true)
    expect(block()).not.toBe(sheetBlock)
    whole()

    flip({ touch: true })                                    // 1000 px again: the sheet
    expect(inSheet()).toBe(true)
    whole()

    type('The low is wrong')
    fireEvent.click(send())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(bodyOf(posts()[0]).context.bar).toEqual(HELD.bar)
  })

  it('an alert showing when it crosses is still what the box is described by, after the bar', () => {
    open(FIVE.bar)
    type('ab')
    fireEvent.click(send())
    flip({ touch: true })
    expect(describers()).toEqual([block(), screen.getByRole('alert')])
    flip({ touch: false })
    expect(describers()).toEqual([block(), screen.getByRole('alert')])
  })
})
