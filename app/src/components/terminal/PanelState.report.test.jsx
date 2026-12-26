// The shared state block's error kind ends with a quiet "Report this" (2026-12-26): a read that failed is worth a
// report, with the block's own sentence as its first words. The other kinds are not the app failing and get no link.
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import PanelState from './PanelState'
import { OPEN_REPORT_EVENT, markFeedbackMenuMounted } from '../feedbackDoor'

let release = null
afterEach(() => { cleanup(); release?.(); release = null })

const link = () => screen.queryByRole('link', { name: 'Report this' })

describe('PanelState: Report this', () => {
  it('an error with a Retry shows the link beside it, in the same row', () => {
    render(<PanelState kind="error" title="The news could not be read just now." testId="s"
      action={<button type="button">Retry</button>} />)
    const row = screen.getByRole('button', { name: 'Retry' }).parentElement
    expect(within(row).getByRole('link', { name: 'Report this' })).toBeInTheDocument()
    expect(within(screen.getByTestId('s')).getAllByRole('button')).toHaveLength(1)
  })

  it('an error with no action still offers it', () => {
    render(<PanelState kind="error" title="Your names could not be read just now." />)
    expect(link()).toBeInTheDocument()
  })

  it('the report starts with the sentence the block shows', async () => {
    release = markFeedbackMenuMounted()
    render(<PanelState kind="error" title="The news could not be read just now." />)
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    fireEvent.click(link())
    const detail = await opened
    expect(detail.kind).toBe('problem')
    expect(detail.prefill).toBe('I got this message: "The news could not be read just now." ')
  })

  it('a title that is not plain words opens an empty box, never "[object Object]"', async () => {
    release = markFeedbackMenuMounted()
    render(<PanelState kind="error" title={<span>The read failed.</span>} />)
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    fireEvent.click(link())
    expect((await opened).prefill).toBe('')
  })

  it.each(['empty', 'locked', 'input', 'paused'])('the %s kind has no link', (kind) => {
    render(<PanelState kind={kind} title="Nothing here." action={<button type="button">Go</button>} />)
    expect(link()).toBeNull()
  })

  it('report={false} leaves it out of an error too, and an error with neither has no action row', () => {
    const { container } = render(<PanelState kind="error" title="x" report={false} />)
    expect(link()).toBeNull()
    expect(container.querySelector('[data-kind="error"]').textContent).toBe('x')
  })
})
