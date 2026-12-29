// Wave 10 lane DR-C (design finding D-4): the New note window's search field, its
// groups, and the "Preview before you use it" flow -- for both a ready-made
// template and a member's own. The rows' own click/Enter/Space behaviour is in
// TemplatePicker.gallery.test.jsx, on the unfiltered window.
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { MemoryRouter } from 'react-router-dom'
import TemplatePicker from './TemplatePicker'
import { loadTemplates } from '../../lib/templatesLoader'

// Wave 7 Task 7.4: the picker reads the catalog through the loader (no static import). Loaded once up front, the
// picker renders synchronously, as it does on the page once the catalog has arrived.
beforeAll(() => loadTemplates())
import { TEMPLATES, FAMILIES, getTemplate } from '../../lib/notebookTemplates'

function renderPicker(props = {}) {
  const onPick = vi.fn()
  render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <TemplatePicker onPick={onPick} {...props} />
      </SWRConfig>
    </MemoryRouter>,
  )
  return { onPick }
}

const search = () => screen.getByRole('searchbox', { name: 'Search templates' })
const allCardKeys = () => [...document.querySelectorAll('[data-template-key]')].map((el) => el.getAttribute('data-template-key'))

describe('D-4 -- the search field filters the ready-made templates', () => {
  it('typing a word from a description narrows to the templates that match it, by name', () => {
    renderPicker()
    const target = getTemplate('options-trade-plan')
    fireEvent.change(search(), { target: { value: 'greeks' } }) // only in options-trade-plan's description
    expect(allCardKeys()).toEqual([target.key])
    expect(screen.getByRole('button', { name: target.label })).toBeInTheDocument()
  })

  it('matches on the template name itself, case-insensitively', () => {
    renderPicker()
    fireEvent.change(search(), { target: { value: 'MISTAKE LOG' } })
    expect(allCardKeys()).toEqual(['mistake-log'])
  })

  it('Blank note stays offered even while a search is narrow', () => {
    renderPicker()
    fireEvent.change(search(), { target: { value: 'mistake log' } })
    expect(screen.getByRole('button', { name: 'Blank note' })).toBeInTheDocument()
  })

  it('a query matching nothing says so, and shows no cards (non-vacuity: the catalog really has no such word)', () => {
    renderPicker()
    const nonsense = 'zzzznosuchtemplateword'
    expect(TEMPLATES.some((t) => `${t.label} ${t.description} ${t.when}`.toLowerCase().includes(nonsense))).toBe(false)
    fireEvent.change(search(), { target: { value: nonsense } })
    expect(allCardKeys()).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent(`No templates match “${nonsense}”.`)
  })

  it('the clear (x) button empties the query and restores every card', () => {
    renderPicker()
    fireEvent.change(search(), { target: { value: 'mistake log' } })
    expect(allCardKeys().length).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(search()).toHaveValue('')
    expect(allCardKeys().length).toBe(TEMPLATES.length)
  })

  it('also filters "Your templates" by name; Manage waits while it does', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ templates: [
        { id: 't1', name: 'Morning plan', title: '', createdAt: '2' },
        { id: 't2', name: 'Risk audit', title: '', createdAt: '1' },
      ] }),
    }))
    renderPicker({ onPickMember: vi.fn(), onManageTemplates: vi.fn() })
    await screen.findByRole('button', { name: 'Morning plan' })
    fireEvent.change(search(), { target: { value: 'risk' } })
    expect(screen.queryByRole('button', { name: 'Morning plan' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Risk audit' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Manage your plain templates' })).toBeNull()
    // none of them: the whole group is left out, its heading too
    fireEvent.change(search(), { target: { value: 'mistake log' } })
    expect(screen.queryByRole('heading', { name: 'Your templates' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByRole('button', { name: 'Morning plan' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Manage your plain templates' })).toBeInTheDocument()
  })
})

describe('D-4 -- the ready-made templates stand in their families', () => {
  const families = () => FAMILIES.map((f) => f.label).filter((label) => screen.queryByRole('group', { name: label }))

  it('every family from the catalog is a group, and a search keeps only those it finds something in', () => {
    renderPicker()
    expect(families()).toEqual(FAMILIES.map((f) => f.label))
    fireEvent.change(search(), { target: { value: 'tilt' } })
    const holding = new Set(TEMPLATES.filter((t) => [t.label, t.description, t.when, ...(t.tags || [])].join(' ').toLowerCase().includes('tilt'))
      .map((t) => FAMILIES.find((f) => f.key === t.family).label))
    expect(holding.size).toBeGreaterThan(0)
    expect(holding.size).toBeLessThan(FAMILIES.length)                       // non-vacuity: the search drops some
    expect(families()).toEqual(FAMILIES.map((f) => f.label).filter((l) => holding.has(l)))
  })

  it('with the note types above them they wait behind one row; that row or a search opens them', () => {
    const Kinds = () => <p>note types</p>
    renderPicker({ kindSection: <Kinds /> })
    const fold = () => screen.getByRole('button', { name: 'Ready-made templates' })
    expect(fold()).toHaveAttribute('aria-expanded', 'false')
    expect(fold()).toHaveTextContent(String(TEMPLATES.length))
    expect(allCardKeys()).toEqual([])
    fireEvent.click(fold())
    expect(fold()).toHaveAttribute('aria-expanded', 'true')
    expect(allCardKeys()).toHaveLength(TEMPLATES.length)
    fireEvent.click(fold())
    expect(allCardKeys()).toEqual([])
    fireEvent.change(search(), { target: { value: 'mistake log' } })
    expect(allCardKeys()).toEqual(['mistake-log'])
    expect(screen.queryByRole('button', { name: 'Ready-made templates' })).toBeNull()
  })
})

describe('the other ways to start', () => {
  const doors = () => ({ onVoice: vi.fn(), onCanvas: vi.fn(), onImport: vi.fn(), onReview: vi.fn() })
  const ways = () => screen.queryByRole('region', { name: 'Other ways to start' })
  const names = () => within(ways()).getAllByRole('button').map((b) => b.getAttribute('aria-label'))

  it('are one group of rows, only those the host has a door for', () => {
    renderPicker({ starts: doors() })
    expect(names()).toEqual(['Voice note', 'Trade-plan canvas', 'Import notes', 'Draft a review', 'Document a setup'])
  })

  it('without a door only the setup page is left', () => {
    renderPicker()
    expect(names()).toEqual(['Document a setup'])
  })

  it('Draft a review opens its three periods under it, and one of them runs the host\'s door', () => {
    const starts = doors()
    renderPicker({ starts })
    const row = screen.getByRole('button', { name: 'Draft a review' })
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(names()).toHaveLength(5)
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    const periods = names().slice(4, -1)
    expect(periods).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: periods[1] }))
    expect(starts.onReview).toHaveBeenCalledTimes(1)
    expect(starts.onReview).toHaveBeenCalledWith('weekly')
  })

  it('a search finds them by their words, and leaves the group out when it finds none', () => {
    renderPicker({ starts: doors() })
    fireEvent.change(search(), { target: { value: 'obsidian' } })
    expect(names()).toEqual(['Import notes'])
    fireEvent.change(search(), { target: { value: 'mistake log' } })
    expect(ways()).toBeNull()
  })
})

describe('D-4 -- preview a built-in template before using it', () => {
  it('opens a read-only render of the body (never the raw JSON), named by the template', async () => {
    renderPicker()
    const tpl = getTemplate('trade-plan')
    fireEvent.click(screen.getByRole('button', { name: `Preview ${tpl.label}` }))
    const dialog = await screen.findByRole('dialog', { name: tpl.label })
    // a heading from the template's own body renders as a real heading, not a JSON string
    expect(within(dialog).getByRole('heading', { name: 'Entry / Stop / Target / Size' })).toBeInTheDocument()
    expect(dialog.textContent).not.toMatch(/"type":\s*"doc"/)
    expect(dialog.textContent).not.toContain('{"type"')
  })

  it('"Use" hands onPick the SAME catalog object the row itself would, then closes', async () => {
    const { onPick } = renderPicker()
    const tpl = getTemplate('weekly-review')
    fireEvent.click(screen.getByRole('button', { name: `Preview ${tpl.label}` }))
    await screen.findByRole('dialog', { name: tpl.label })
    fireEvent.click(screen.getByRole('button', { name: 'Use' }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith(getTemplate(tpl.key))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('Escape closes the preview and returns focus to the Preview button that opened it', async () => {
    renderPicker()
    const tpl = getTemplate('goals')
    const opener = screen.getByRole('button', { name: `Preview ${tpl.label}` })
    opener.focus()
    fireEvent.click(opener)
    await screen.findByRole('dialog', { name: tpl.label })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(opener)
  })

  it('its × closes without ever calling onPick', async () => {
    const { onPick } = renderPicker()
    const tpl = getTemplate('risk-checklist')
    fireEvent.click(screen.getByRole('button', { name: `Preview ${tpl.label}` }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: tpl.label })).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onPick).not.toHaveBeenCalled()
  })

  it('the arrow-key roving group ignores the Preview buttons (only [data-template-card] cards move)', () => {
    renderPicker()
    const previews = screen.getAllByRole('button', { name: /^Preview /u })
    expect(previews.length).toBe(TEMPLATES.length)
    for (const btn of previews) expect(btn.hasAttribute('data-template-card')).toBe(false)
  })
})

describe('D-4 -- preview a member template before using it', () => {
  const templates = [{ id: 't1', name: 'Morning plan', title: '', createdAt: '1' }]
  const fullBody = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Focus list' }] }] }

  beforeEach(() => {
    global.fetch = vi.fn(async (url) => {
      const u = String(url)
      if (u === '/api/j2/note-templates') return { ok: true, json: async () => ({ templates }) }
      if (u === '/api/j2/note-templates/t1') {
        return { ok: true, json: async () => ({ template: { ...templates[0], bodyJson: fullBody, properties: {} } }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })
  })

  it('reads the full body on demand and renders it read-only', async () => {
    renderPicker({ onPickMember: vi.fn() })
    await screen.findByRole('button', { name: 'Morning plan' })
    fireEvent.click(screen.getByRole('button', { name: 'Preview Morning plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Morning plan' })
    await within(dialog).findByRole('heading', { name: 'Focus list' })
    expect(global.fetch).toHaveBeenCalledWith('/api/j2/note-templates/t1', expect.anything())
  })

  it('"Use" calls the window\'s own onPickMember with the summary (same door as the row)', async () => {
    const onPickMember = vi.fn()
    renderPicker({ onPickMember })
    await screen.findByRole('button', { name: 'Morning plan' })
    fireEvent.click(screen.getByRole('button', { name: 'Preview Morning plan' }))
    await screen.findByRole('dialog', { name: 'Morning plan' })
    await within(screen.getByRole('dialog')).findByRole('heading', { name: 'Focus list' })
    fireEvent.click(screen.getByRole('button', { name: 'Use' }))
    expect(onPickMember).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', name: 'Morning plan' }))
  })

  it('a failed read says so, in our own words, and disables "Use"', async () => {
    global.fetch = vi.fn(async (url) => {
      const u = String(url)
      if (u === '/api/j2/note-templates') return { ok: true, json: async () => ({ templates }) }
      return { ok: false, status: 500, json: async () => ({}) }
    })
    renderPicker({ onPickMember: vi.fn() })
    await screen.findByRole('button', { name: 'Morning plan' })
    fireEvent.click(screen.getByRole('button', { name: 'Preview Morning plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Morning plan' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Couldn't load this template.")
    expect(dialog).not.toHaveTextContent(/500|request failed/)
    expect(within(dialog).getByRole('button', { name: 'Use' })).toBeDisabled()
  })
})
