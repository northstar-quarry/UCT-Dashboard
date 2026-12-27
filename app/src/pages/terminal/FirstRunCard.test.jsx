// Wave 2 (audit 2026-10-08): a brand-new member gets a short, dismissible orientation; the
// dismissal is remembered on the account; a member who already has a board never sees it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

const pref = vi.hoisted(() => ({ prefs: {}, loading: false, setPref: null }))
vi.mock('../../hooks/usePreferences', () => ({
  parsePref: (raw, fb) => { try { return raw == null ? fb : JSON.parse(raw) } catch { return fb } },
  default: () => ({ prefs: pref.prefs, loading: pref.loading, setPref: pref.setPref }),
}))
import FirstRunCard, { ORIENTATION_PREF, FIRST_RUN_JOBS, FIRST_RUN_SAY } from './FirstRunCard'
import { STARTER_BOARDS } from './starterBoards'
import parseCommand from './parseCommand'
import readPlain from './plainWords'
import { toolGroups } from './panels/toolsModel'

beforeEach(() => { pref.prefs = {}; pref.loading = false; pref.setPref = vi.fn() })
afterEach(cleanup)

describe('first-run orientation', () => {
  it('shows for a member with no saved board, as jobs in plain words with no code on any button', () => {
    render(<FirstRunCard onTry={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'What do you want to do?' })).toBeTruthy()
    for (const j of FIRST_RUN_JOBS) expect(screen.getByRole('button', { name: j.say }).textContent).not.toMatch(/\b[A-Z]{3,}\b/)
  })

  it('every job opens something real: a ready-made board, or a command that opens a tool', () => {
    const onTry = vi.fn()
    const onStarter = vi.fn()
    render(<FirstRunCard onTry={onTry} onStarter={onStarter} />)
    for (const j of FIRST_RUN_JOBS) {
      fireEvent.click(screen.getByRole('button', { name: j.say }))
      if (j.board) expect(onStarter).toHaveBeenLastCalledWith(STARTER_BOARDS.find((b) => b.id === j.board))
      else {
        expect(parseCommand(j.cmd)).toMatchObject({ ok: true, type: 'function' })
        expect(onTry).toHaveBeenLastCalledWith(j.cmd)
      }
    }
    expect(onStarter.mock.calls.every(([b]) => b)).toBe(true)
  })

  it('names the box only where the box reads plain words, and each example opens a tool', () => {
    render(<FirstRunCard />)
    expect(screen.queryByText(/type it in the box/)).toBeNull()
    cleanup()
    const plain = vi.fn()
    render(<FirstRunCard plain={plain} />)
    const groups = toolGroups({ auth: { loading: true } })
    for (const t of FIRST_RUN_SAY) {
      fireEvent.click(screen.getByRole('button', { name: t }))
      expect(plain).toHaveBeenLastCalledWith(t)
      expect(readPlain(t, { groups })?.kind, t).toBe('tool')
    }
  })

  it('dismissing hides it and remembers that on the account', () => {
    render(<FirstRunCard />)
    fireEvent.click(screen.getByTestId('terminal-firstrun-dismiss'))
    expect(screen.queryByTestId('terminal-firstrun')).toBeNull()
    expect(pref.setPref).toHaveBeenCalledWith(ORIENTATION_PREF, '1')
  })

  it('CONTROL: a member who has a board, or dismissed it before, never sees it', () => {
    pref.prefs = { terminal_layout: '{}' }
    render(<FirstRunCard />)
    expect(screen.queryByTestId('terminal-firstrun')).toBeNull()
    cleanup()
    pref.prefs = { [ORIENTATION_PREF]: '1' }
    render(<FirstRunCard />)
    expect(screen.queryByTestId('terminal-firstrun')).toBeNull()
  })

  it('does not decide while preferences are still loading', () => {
    pref.loading = true
    render(<FirstRunCard />)
    expect(screen.queryByTestId('terminal-firstrun')).toBeNull()
  })
})
