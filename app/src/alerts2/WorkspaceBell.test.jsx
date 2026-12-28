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
