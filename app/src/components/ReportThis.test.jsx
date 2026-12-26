// "Report this" beside an error line (ReportThis.jsx, 2026-12-26): one press opens the report panel over the page with
// the sentence the member was shown already in the box. On a page with no Help host it is a plain link to the
// Support page's form.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ReportThis from './ReportThis'
import { REPORT_THIS_HREF, REPORT_THIS_LABEL, reportWords } from './reportThisWords'
import { OPEN_REPORT_EVENT, markFeedbackMenuMounted } from './feedbackDoor'

/** The next "open the report panel" the door fires (it fires on the next frame). */
function nextOpen() {
  return new Promise((resolve) => {
    window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
  })
}
const link = () => screen.getByRole('link', { name: REPORT_THIS_LABEL })

let release = null
afterEach(() => { cleanup(); release?.(); release = null })

describe('the words that go in the box', () => {
  it('the sentence the member was shown, as the start of their own', () => {
    expect(reportWords('Failed to load news')).toBe('I got this message: "Failed to load news" ')
  })

  it('on one line, and no longer than 240 characters of it', () => {
    expect(reportWords('  The news\n  could not   be read.  ')).toBe('I got this message: "The news could not be read." ')
    const long = reportWords('x'.repeat(400))
    expect(long).toBe(`I got this message: "${'x'.repeat(240)}" `)
  })

  it('nothing shown is no words: the box opens empty', () => {
    expect(reportWords('')).toBe('')
    expect(reportWords(null)).toBe('')
    expect(reportWords('   ')).toBe('')
  })
})

describe('with the Help host on the page', () => {
  it('a press opens the report panel as a problem, with the sentence in the box, and stays on the page', async () => {
    release = markFeedbackMenuMounted()
    render(<ReportThis said="Failed to load news" />)
    const opened = nextOpen()
    // false: the press was handled here, the link did not navigate
    expect(fireEvent.click(link())).toBe(false)
    const detail = await opened
    expect(detail.kind).toBe('problem')
    expect(detail.prefill).toBe('I got this message: "Failed to load news" ')
    expect(detail.returnTo).toBe(link())             // closing the panel hands focus back to the link
    expect(detail.context).toBeNull()                 // the panel collects the page and the failed requests itself
  })

  it('tells its caller once the panel was asked for (the toast closes itself on it)', async () => {
    release = markFeedbackMenuMounted()
    const onOpen = vi.fn()
    render(<ReportThis said="Failed to load news" onOpen={onOpen} />)
    const opened = nextOpen()
    fireEvent.click(link())
    await opened
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('with nothing said the panel opens with an empty box', async () => {
    release = markFeedbackMenuMounted()
    render(<ReportThis />)
    const opened = nextOpen()
    fireEvent.click(link())
    expect((await opened).prefill).toBe('')
  })
})

describe('with no Help host (a page outside the shell)', () => {
  it('it is a plain link to the Support page form: the press is left alone and nothing is opened', async () => {
    render(<ReportThis said="Failed to load news" />)
    expect(link()).toHaveAttribute('href', REPORT_THIS_HREF)
    expect(REPORT_THIS_HREF).toBe('/support?view=new')
    let fired = false
    const note = () => { fired = true }
    window.addEventListener(OPEN_REPORT_EVENT, note)
    // jsdom does not navigate; the click handler stops the event only when a host took it
    link().addEventListener('click', (e) => e.preventDefault(), { once: true })
    fireEvent.click(link())
    await new Promise((r) => setTimeout(r, 40))
    window.removeEventListener(OPEN_REPORT_EVENT, note)
    expect(fired).toBe(false)
  })

  it('and its caller is not told the panel opened, because it did not', () => {
    const onOpen = vi.fn()
    render(<ReportThis said="Failed to load news" onOpen={onOpen} />)
    link().addEventListener('click', (e) => e.preventDefault(), { once: true })
    fireEvent.click(link())
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('how it is drawn', () => {
  it('a link, never a button, and it takes the caller’s class beside its own', () => {
    render(<ReportThis said="x" className="mine" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(link().className).toMatch(/mine/)
    expect(link().hasAttribute('data-report-this')).toBe(true)
  })
})
