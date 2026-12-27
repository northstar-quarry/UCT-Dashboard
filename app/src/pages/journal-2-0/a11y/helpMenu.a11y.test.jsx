// S14 (audit 2026-11-05): the ONE Help menu, open, with every row -- axe reads it. And the Journal header's Help
// button, which replaced the second "?".
// Release 2 of Help (2026-12-23): the menu is the Help host's (components/help/HelpHost.jsx draws
// components/help/HelpMenu.jsx); the corner "?" that used to own it (FeedbackWidget) is deleted.
import { describe, expect, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { axeSurface } from './surface'
import { openFeedback, registerShortcutsHost } from '../../../components/feedbackDoor'
import { latchNotebookFlags } from '../lib/offline/notebookFlags'

vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }), useIsPaid: () => true }))
vi.mock('../../../hooks/useHideOnScroll', () => ({ default: () => false }))
vi.mock('../../../hooks/useScrollLocked', () => ({ default: () => false }))
vi.mock('../../../hooks/useSupportUnread', () => ({ default: () => 0 }))

import HelpHost from '../../../components/help/HelpHost'
import '../../../components/help/HelpMenu'     // the menu's chunk, loaded up front so the host's lazy load resolves at once
import HelpAnswerLink from '../components/notebook/HelpAnswerLink'

describe('the Help menu -- axe', () => {
  axeSurface('help-menu:open', async () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: true })
    let release
    act(() => { release = registerShortcutsHost(() => {}) })
    render(<MemoryRouter><main><HelpHost /></main></MemoryRouter>)
    openFeedback('menu')
    const menu = await screen.findByRole('menu', { name: 'Help' })
    expect(menu).toBeInTheDocument()
    // every row, by the name a screen reader says
    const names = ['Report a problem', 'Share an idea', 'Ask a question', 'Search help', 'Keyboard shortcuts', 'Tours', 'Your reports', 'What’s new']
    const rows = screen.getAllByRole('menuitem')
    expect(rows).toHaveLength(names.length)
    names.forEach((name, i) => expect(rows[i]).toBe(screen.getByRole('menuitem', { name })))
    act(() => { release() })
  })

  axeSurface('help-answer-link', async () => {
    render(<MemoryRouter><main><p>Import notes <HelpAnswerLink faqId="notebook-import" topic="importing notes" /></p></main></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Help: importing notes (opens in a new tab)' })).toBeInTheDocument()
  })
})
