import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { MemoryRouter } from 'react-router-dom'

/**
 * Wave 6 (lane E, item 4) — the member picks which of THEIR plain templates starts each daily note: a preference,
 * kept by the app's preferences store. Follow-up C (one room for templates): the control lives in Manage templates,
 * under the member's plain templates; the New note window lists and picks, and its Manage opens the manager there.
 */
const setPref = vi.fn()
let prefs = {}
vi.mock('../../../../hooks/usePreferences', async (importOriginal) => ({
  ...(await importOriginal()),
  default: () => ({ prefs, setPref }),
}))

import TemplatePicker from './TemplatePicker'
import { PlainTemplatesManage } from './MemberTemplates'
import { choicesOf, choose, chosen, optionsOffered } from '../../tabs/__tests__/menuDoors'

const DAILY = 'Daily notes start from'
const TEMPLATES = [{ id: 't1', name: 'Morning plan', title: 'Plan', createdAt: '1' },
  { id: 't2', name: 'Weekly wrap', title: 'Wrap', createdAt: '2' }]
beforeEach(() => {
  setPref.mockClear()
  prefs = {}
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ templates: TEMPLATES }) }))
})

const wrap = (ui) => render(
  <MemoryRouter>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>
  </MemoryRouter>,
)
const renderGroup = () => wrap(<PlainTemplatesManage />)
const renderPicker = (props = {}) => wrap(<TemplatePicker onPick={vi.fn()} onPickMember={vi.fn()} {...props} />)

describe('the daily template, in Manage templates', () => {
  const settled = () => screen.findByRole('button', { name: /^Daily notes start from: / })
  it('defaults to a blank page, lists plain templates only, and choosing one saves the preference', async () => {
    renderGroup()
    await settled()
    expect(chosen(DAILY)).toBe('A blank page')
    expect(choicesOf(DAILY)).toEqual(['A blank page', 'Morning plan', 'Weekly wrap'])
    choose(DAILY, 'Morning plan')
    expect(setPref).toHaveBeenCalledWith('notebook_daily_template', 't1')
  })

  it('shows the saved choice, also on the template\'s own row; one whose template is gone reads as a blank page', async () => {
    prefs = { notebook_daily_template: 't1' }
    const { unmount } = renderGroup()
    await settled()
    expect(chosen(DAILY)).toBe('Morning plan')
    expect(document.querySelector('[data-plain-template="t1"]')).toHaveTextContent('Daily notes start from it · Plan')
    expect(document.querySelector('[data-plain-template="t2"]')).not.toHaveTextContent('Daily notes start from it')
    unmount()
    prefs = { notebook_daily_template: 'deleted-long-ago' }
    renderGroup()
    await settled()
    expect(chosen(DAILY)).toBe('A blank page')
  })
})

describe('the daily template, from the New note window', () => {
  it('Manage opens the manager at the plain templates; the window has no daily control of its own', async () => {
    prefs = { notebook_daily_template: 't2' }
    const onManageTemplates = vi.fn()
    renderPicker({ onManageTemplates })
    fireEvent.click(await screen.findByRole('button', { name: 'Manage your plain templates' }))
    expect(onManageTemplates).toHaveBeenLastCalledWith('plain')   // the place only (final fix 2c: no opener is handed up)
    expect(screen.queryByText(/Daily notes start from/)).toBeNull()
  })

  it('the picker picks: Use (the card) and Preview stay; Rename, Delete and Share are the manager\'s now', async () => {
    renderPicker({ onManageTemplates: vi.fn() })
    expect(await screen.findByRole('button', { name: /^Morning plan/ })).toBeInTheDocument()   // the card is Use
    expect(screen.getByRole('button', { name: 'Preview Morning plan' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Options for / })).toBeNull()
  })

  // Fix round 1 (2c): when the manager's door cannot open (its switch not latched yet, an offline cold start), the
  // picker keeps its own controls, so a plain template is never without a manager.
  it('without a door to the manager: no Manage, and the picker keeps its own Rename, Delete and daily control', async () => {
    prefs = { notebook_daily_template: 't2' }
    renderPicker()
    expect(await screen.findByRole('button', { name: /^Morning plan/ })).toBeInTheDocument()  // the card still picks
    expect(screen.queryByRole('button', { name: 'Manage your plain templates' })).toBeNull()
    expect(optionsOffered('Morning plan')).toEqual(['Rename', 'Delete'])
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(chosen(DAILY)).toBe('Weekly wrap')
    choose(DAILY, 'Morning plan')
    expect(setPref).toHaveBeenCalledWith('notebook_daily_template', 't1')
  })
})
