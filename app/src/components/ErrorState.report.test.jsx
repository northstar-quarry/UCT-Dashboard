// The app's one "this section did not load" block (ErrorState.jsx) offers a quiet "Report this" under its sentence
// (2026-12-26). Retry stays the one button.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import ErrorState from './ErrorState'
import { OPEN_REPORT_EVENT, markFeedbackMenuMounted } from './feedbackDoor'

let release = null
afterEach(() => { cleanup(); release?.(); release = null })

describe('ErrorState', () => {
  it('says its sentence as an alert, with Retry and a quiet link to report it', () => {
    const onRetry = vi.fn()
    render(<ErrorState compact message="Failed to load news" onRetry={onRetry} />)
    const block = screen.getByRole('alert')
    expect(block).toHaveTextContent('Failed to load news')
    expect(within(block).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(block).getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(within(block).getByRole('link', { name: 'Report this' })).toBeInTheDocument()
  })

  it('the report starts with the sentence the block shows', async () => {
    release = markFeedbackMenuMounted()
    render(<ErrorState message="Your alerts could not be loaded right now." />)
    const opened = new Promise((resolve) => {
      window.addEventListener(OPEN_REPORT_EVENT, (e) => resolve(e.detail), { once: true })
    })
    fireEvent.click(screen.getByRole('link', { name: 'Report this' }))
    const detail = await opened
    expect(detail.kind).toBe('problem')
    expect(detail.prefill).toBe('I got this message: "Your alerts could not be loaded right now." ')
  })

  it('with no Retry there is still the link; the block fills a page unless it is compact', () => {
    const { container } = render(<ErrorState />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Report this' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
    expect(container.querySelector('[data-testid="section-error"]')).toBeTruthy()
  })

  it('report={false} leaves the link out', () => {
    render(<ErrorState report={false} onRetry={() => {}} />)
    expect(screen.queryByRole('link', { name: 'Report this' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('with neither Retry nor the link there is no empty row under the sentence', () => {
    render(<ErrorState report={false} message="Nothing to do here." />)
    const block = screen.getByRole('alert')
    expect(within(block).queryByRole('button')).toBeNull()
    expect(within(block).queryByRole('link')).toBeNull()
    // the icon and the sentence, nothing after them
    expect(block.children).toHaveLength(2)
    expect(block.lastElementChild).toHaveTextContent('Nothing to do here.')
  })
})
