// The whole-notebook Export dialog through 8A's axe harness (wave 8, lane 8C, C4) -- the rail
// file a11y/notebookSurfaces.js names for this surface. The dialog is a Sheet, which portals
// to document.body, so the run is over the body (component level).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ExportDialog from './ExportDialog'
import { expectNoAxeViolations } from '../../../a11y/axeHarness'
import { choose, chosen } from '../../../lib/testing/card.testkit'

describe('ExportDialog -- axe', () => {
  it('as it opens, the format and what it keeps showing: zero violations', async () => {
    render(<ExportDialog open onClose={() => {}} />)
    expect(chosen('Format')).toBe('Markdown')
    await expectNoAxeViolations(document.body)
  })

  it('another format chosen: zero violations', async () => {
    render(<ExportDialog open onClose={() => {}} />)
    choose('Format', 'Word (.docx)')
    expect(chosen('Format')).toBe('Word (.docx)')
    await expectNoAxeViolations(document.body)
  })

  it('a file that could not be made: zero violations, and it is said as an alert', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    render(<ExportDialog open onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Your notes couldn't be put together just now. Try again.")
    await expectNoAxeViolations(document.body)
  })
})
