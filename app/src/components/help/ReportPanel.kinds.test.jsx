// One panel with a switch (2026-12-26): Problem, Idea, Question. The words go with the member when they change
// their mind about which it is; each kind keeps its own when both hold some.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel from './ReportPanel'
import { getDraft, resetDrafts, setDraft } from './reportDraft'
import { setReplyTime } from './replyTime'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

/** A bar a chart menu reported, from the fixture the bar words are held to (docs/test-data/bar-report-words.json). */
function fixtureBar() {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    const at = path.join(dir, 'docs', 'test-data', 'bar-report-words.json')
    if (fs.existsSync(at)) {
      const fixture = JSON.parse(fs.readFileSync(at, 'utf8'))
      return { bar: fixture.sentences[0].bar, now: Date.parse(fixture.now) }
    }
    dir = path.dirname(dir)
  }
  throw new Error('ReportPanel.kinds.test: docs/test-data/bar-report-words.json not found')
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = () => json({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1_766_500_000 })
const box = () => screen.getByRole('textbox')
const type = (text) => fireEvent.change(box(), { target: { value: text } })
const group = () => screen.getByRole('radiogroup', { name: 'What you are sending' })
const radio = (name) => within(group()).getByRole('radio', { name })
const chosen = () => within(group()).getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent)

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
  setReplyTime(null)       // nothing asks how long a reply takes: a held fetch here holds the report alone
  globalThis.fetch = vi.fn(async () => sent())
})
afterEach(() => {
  cleanup()
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('the switch', () => {
  it('is a group of three choices in plain words, with the one being written chosen', () => {
    render(<ReportPanel kind="idea" onClose={() => {}} />)
    expect(within(group()).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Problem', 'Idea', 'Question'])
    expect(chosen()).toEqual(['Idea'])
  })

  it('only the chosen one is a Tab stop; the arrow keys reach the others', () => {
    render(<ReportPanel onClose={() => {}} />)
    expect(within(group()).getAllByRole('radio').map((r) => r.tabIndex)).toEqual([0, -1, -1])
  })

  it('is there in the sheet too', () => {
    narrow()
    render(<ReportPanel onClose={() => {}} />)
    expect(chosen()).toEqual(['Problem'])
  })

  it('choosing another kind changes the title, the question and the placeholder', () => {
    render(<ReportPanel onClose={() => {}} />)
    fireEvent.click(radio('Question'))
    expect(screen.getByRole('dialog', { name: 'Ask a question' })).toBeTruthy()
    expect(box()).toHaveAccessibleName('What do you want to know?')
    expect(box().getAttribute('placeholder')).toBe('What do you want to know?')
    expect(chosen()).toEqual(['Question'])
    fireEvent.click(radio('Idea'))
    expect(screen.getByRole('dialog', { name: 'Share an idea' })).toBeTruthy()
    expect(box()).toHaveAccessibleName('What would make this better?')
  })

  it('pressing the kind already chosen does nothing', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('Some words')
    const before = box()
    fireEvent.click(radio('Problem'))
    expect(box()).toBe(before)
    expect(box().value).toBe('Some words')
  })
})

describe('the words go with the member', () => {
  it('what was typed is in the box of the kind chosen, and no longer kept under the old one', () => {
    render(<ReportPanel onClose={() => {}} />)
    type('Could the watchlist show volume?')
    fireEvent.click(radio('Idea'))
    expect(box().value).toBe('Could the watchlist show volume?')
    expect(getDraft('idea').text).toBe('Could the watchlist show volume?')
    expect(getDraft('problem').text).toBe('')
  })

  it('when both kinds hold words, each keeps its own and the switch shows the other one’s', () => {
    setDraft('idea', 'An idea from earlier')
    render(<ReportPanel onClose={() => {}} />)
    type('A problem from now')
    fireEvent.click(radio('Idea'))
    expect(box().value).toBe('An idea from earlier')
    fireEvent.click(radio('Problem'))
    expect(box().value).toBe('A problem from now')
  })

  it('what the panel was opened with leads once: it does not come back after the member has moved on', () => {
    render(<ReportPanel kind="question" prefill="About report 7: " onClose={() => {}} />)
    expect(box().value).toBe('About report 7: ')
    fireEvent.click(radio('Problem'))
    expect(box().value).toBe('About report 7: ')         // carried, as any words are
    type('')
    fireEvent.click(radio('Question'))
    expect(box().value).toBe('')
  })

  it('sends as the kind chosen', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('Could the watchlist show volume?')
    fireEvent.click(radio('Idea'))
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    await screen.findByRole('heading', { name: /^Sent\./ })
    const post = globalThis.fetch.mock.calls.find((c) => c[1]?.method === 'POST' && typeof c[1].body === 'string')
    expect(JSON.parse(post[1].body).kind).toBe('idea')
  })
})

describe('focus', () => {
  it('chosen with a press, the text box takes focus: the member came to write', () => {
    render(<ReportPanel onClose={() => {}} />)
    fireEvent.click(radio('Idea'))
    expect(document.activeElement).toBe(box())
  })

  it('chosen with the arrow keys, focus stays on the switch, on the kind now chosen', () => {
    render(<ReportPanel onClose={() => {}} />)
    const first = radio('Problem')
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(chosen()).toEqual(['Idea'])
    expect(document.activeElement).toBe(radio('Idea'))
    fireEvent.keyDown(radio('Idea'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(radio('Question'))
    fireEvent.keyDown(radio('Question'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(radio('Problem'))       // wraps
    fireEvent.keyDown(radio('Problem'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(radio('Question'))
    fireEvent.keyDown(radio('Question'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(radio('Idea'))
  })

  it('any other key on the switch is not its own', () => {
    render(<ReportPanel onClose={() => {}} />)
    const first = radio('Problem')
    first.focus()
    expect(fireEvent.keyDown(first, { key: 'a' })).toBe(true)
    expect(chosen()).toEqual(['Problem'])
  })
})

describe('when the switch stands still, and when it is not there', () => {
  it('while a send is on its way the choices say they are off and do nothing', async () => {
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    expect(within(group()).getAllByRole('radio').map((r) => r.getAttribute('aria-disabled'))).toEqual(['true', 'true', 'true'])
    fireEvent.click(radio('Idea'))
    fireEvent.keyDown(radio('Problem'), { key: 'ArrowRight' })
    expect(chosen()).toEqual(['Problem'])
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    await act(async () => { answer(sent()) })
  })

  it('a receipt has no switch', async () => {
    render(<ReportPanel onClose={() => {}} />)
    type('The chart froze')
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }))
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('a report about one bar of a chart is a problem and nothing else', () => {
    const { bar, now } = fixtureBar()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    render(<ReportPanel kind="problem" context={{ bar }} onClose={() => {}} />)
    expect(document.querySelector('[data-report-bar]')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('so is the error screen’s report', () => {
    render(<ReportPanel context={{ crash: true }} standalone onClose={() => {}} />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})
