// The Template library and its detail sheet as a screen reader meets them (WebKit + axe walk, 2026-10-27; axe was
// clean, these are the announcement-quality findings it cannot score):
//   1. a TAP-opened detail gives focus back to the row's Preview button on close (WebKit never focuses a tapped
//      button, so the Sheet's own record was the New note panel);
//   2. a row says its title in its press and in the Preview beside it, never a third time as a named group;
//   3. the detail has one way out (the header x, "Close") and every button in it has its own name.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within, cleanup, act, waitFor } from '@testing-library/react'
import TemplateLibrarySection, { SECTION_TITLE } from './TemplateLibrarySection'
import TemplateDetailSheet from './TemplateDetailSheet'
import { CUSTOMIZE_LABEL, USE_LABEL } from './libraryUse'

vi.mock('./openAdoptSheet', () => ({ openAdoptSheet: vi.fn(() => () => {}) }))

const json = (status, body) => ({ ok: status < 400, status, json: async () => body })
const row = (o) => ({ description: '', category: 'journal', author: 'UCT', itemType: 'style', usedBy: 0,
  helpfulCount: 0, contains: [], inYourTemplates: false, ...o })
const LIB = [
  row({ id: 'g-night', title: 'Night-before prep', group: 'night_before' }),
  row({ id: 'g-recap', title: 'Daily recap', group: 'after_close' }),
]

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = new URL(String(url), 'http://x')
    const method = init.method || 'GET'
    if (u.pathname === '/api/j2/template-gallery/library' && method === 'GET') return json(200, { templates: LIB })
    if (u.pathname.endsWith('/preview-mine')) return json(200, { slots: [], cards: [], tools: [], questions: [] })
    const m = u.pathname.match(/^\/api\/j2\/template-gallery\/([^/]+)$/)
    if (m && method === 'GET') return json(200, { template: { id: m[1], bodyJson: { type: 'doc', content: [] } } })
    return json(404, {})
  })
})
afterEach(cleanup)

const frames = (n = 3) => act(() => new Promise((resolve) => {
  const step = (k) => (k ? requestAnimationFrame(() => step(k - 1)) : resolve())
  step(n)
}))
const pressOf = (id) => document.querySelector(`[data-library-row="${id}"]`)
const previewOf = (id) => within(pressOf(id).parentElement).getByRole('button', { name: /^Preview / })

/** The section inside a stand-in for the New note sheet's panel, which holds focus the way the real one does. */
async function mount() {
  render(<div role="dialog" aria-label="New note" tabIndex={-1} data-testid="picker"><TemplateLibrarySection /></div>)
  await screen.findByRole('heading', { name: SECTION_TITLE })
  await waitFor(() => expect(pressOf('g-night')).not.toBeNull())
}
const detail = () => screen.getByRole('dialog', { name: 'Night-before prep' })

describe('1. focus after a TAP-opened detail closes', () => {
  /** WebKit's tap: focus stays on the picker; the click lands on the Preview button without focusing it. */
  async function tapOpen() {
    await mount()
    screen.getByTestId('picker').focus()
    fireEvent.click(previewOf('g-night'))
    await frames()
    expect(detail()).toBeInTheDocument()
    expect(document.activeElement).not.toBe(previewOf('g-night'))   // non-vacuity: the tap did not focus it
  }

  it('the header x gives focus back to the Preview button', async () => {
    await tapOpen()
    fireEvent.click(within(detail()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Night-before prep' })).toBeNull()
    expect(document.activeElement).toBe(previewOf('g-night'))
  })

  it('Escape does too', async () => {
    await tapOpen()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Night-before prep' })).toBeNull()
    expect(document.activeElement).toBe(previewOf('g-night'))
  })

  it('CONTROL: a keyboard open (the button focused first) also lands back on that button', async () => {
    await mount()
    previewOf('g-recap').focus()
    fireEvent.click(previewOf('g-recap'))
    await frames()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(previewOf('g-recap'))
  })
})

describe('2. a row says its title twice at most: in its press, then in its Preview', () => {
  it('no named group wraps the row; its two buttons are the title\'s only holders', async () => {
    await mount()
    const row_ = pressOf('g-night').parentElement
    expect(within(row_).queryAllByRole('group')).toHaveLength(0)
    expect(within(row_).queryAllByRole('heading')).toHaveLength(0)
    expect(within(row_).getAllByRole('button')).toEqual([pressOf('g-night'), previewOf('g-night')])
    const namedByTitle = [...row_.querySelectorAll('[aria-labelledby], [aria-label]')]
      .filter((el) => (el.getAttribute('aria-label') || '').includes('Night-before prep'))
    expect(namedByTitle.map((el) => [el.tagName, el.getAttribute('aria-label')])).toEqual([
      ['BUTTON', 'Night-before prep, from the Template library'],
      ['BUTTON', 'Preview Night-before prep, from the Template library']])
  })

  it('CONTROL: the rows stand in one group named by the section\'s heading (the page\'s outline relies on it)', async () => {
    await mount()
    const heading = screen.getByRole('heading', { level: 3, name: SECTION_TITLE })
    const group = screen.getByRole('group', { name: SECTION_TITLE })
    expect(group.getAttribute('aria-labelledby')).toBe(heading.id)
    for (const id of ['g-night', 'g-recap']) expect(group).toContainElement(pressOf(id))
  })
})

describe('3. the detail sheet has one way out', () => {
  it('exactly one "Close" (the header x), and every button in the sheet has its own name', async () => {
    const onClose = vi.fn()
    render(<TemplateDetailSheet item={{ id: 'g-night', title: 'Night-before prep' }} onClose={onClose} />)
    const dlg = await screen.findByRole('dialog', { name: 'Night-before prep' })
    const names = within(dlg).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent.trim())
    expect(names).toEqual(['Close', CUSTOMIZE_LABEL, USE_LABEL])
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
