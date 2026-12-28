// app/src/alerts2/WorkspaceBell.test.jsx — the bell wiggles when an alert goes off and counts what hasn't been checked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import WorkspaceBell from './WorkspaceBell'
import { popSampleAlert } from './popBus'

const renderBell = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AuthContext.Provider value={{ user: { id: 'u1' } }}>
      <MemoryRouter><WorkspaceBell /></MemoryRouter>
    </AuthContext.Provider>
  </SWRConfig>)

describe('WorkspaceBell badge', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('wiggles and counts each alert that goes off; opening the bell clears the count', () => {
    renderBell()
    expect(screen.queryByTestId('bell-count')).toBeNull()
    act(() => { popSampleAlert(); popSampleAlert() })
    expect(screen.getByTestId('bell-count').textContent).toBe('2')
    expect(screen.getByTestId('workspace-bell').querySelector('span').className).toMatch(/wiggle/)
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.queryByTestId('bell-count')).toBeNull()
  })
})

describe('WorkspaceBell inbox', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('lists the sample alerts it counted', () => {
    renderBell()
    act(() => { popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.getByTestId('workspace-bell-menu').textContent).toMatch(/NVDA|AAPL|TSLA|SPY/)
    expect(screen.getByTestId('workspace-bell-menu').textContent).toMatch(/Sample ·/)
  })
})

describe('WorkspaceBell inbox actions', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('Delete asks first, then removes the row; Clear all asks first, then empties the Inbox', () => {
    renderBell()
    act(() => { popSampleAlert(); popSampleAlert(); popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(3)
    fireEvent.click(screen.getAllByTestId('bell-row-delete')[0])
    fireEvent.click(screen.getByTestId('bell-row-delete-confirm'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(2)
    fireEvent.click(screen.getByTestId('bell-clear'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(2)
    fireEvent.click(screen.getByTestId('bell-clear-confirm'))
    expect(screen.queryAllByTestId('bell-inbox-row')).toHaveLength(0)
  })
  it('Set again on a sample opens Create alert on its symbol', async () => {
    renderBell()
    const opened = []
    const on = (e) => opened.push(e.detail)
    window.addEventListener('uct:alert-create', on)
    act(() => { popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    fireEvent.click(screen.getByTestId('bell-row-again'))
    await act(async () => {})
    window.removeEventListener('uct:alert-create', on)
    expect(opened[0]?.sym).toMatch(/^[A-Z]+$/)
  })
})
