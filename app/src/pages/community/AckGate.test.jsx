import { renderWithProviders, screen } from '../../test-utils'
import { vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AckGate from './AckGate'

test('renders disclaimer and agree button when not acked', () => {
  renderWithProviders(
    <AckGate status={{ enabled: true, acked: false }} onAcked={vi.fn()} />,
  )
  expect(screen.getByText(/not financial advice/i)).toBeTruthy()
  expect(screen.getByText(/I understand/i)).toBeTruthy()
})

test('renders nothing when acked', () => {
  const { container } = renderWithProviders(
    <AckGate status={{ enabled: true, acked: true }} onAcked={vi.fn()} />,
  )
  expect(container.firstChild).toBeNull()
})

// ── Not a trap (UX audit 2026-12-27): "Not now" leaves; the tab bar stays above the backdrop. ──

function Where({ name }) { return <div data-testid="where">{name}</div> }
function GoCommunity() {
  const nav = useNavigate()
  return <button onClick={() => nav('/community')}>to community</button>
}
function app(initial) {
  return render(
    <MemoryRouter initialEntries={initial}>
      <Routes>
        <Route path="/today" element={<Where name="today" />} />
        <Route path="/charts" element={<><Where name="charts" /><GoCommunity /></>} />
        <Route path="/community" element={<><Where name="community" /><AckGate status={{ enabled: true, acked: false }} onAcked={vi.fn()} /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

test('"Not now" goes back to the page the member came from', () => {
  app(['/charts'])
  fireEvent.click(screen.getByText('to community'))
  expect(screen.getByTestId('where').textContent).toBe('community')
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(screen.getByTestId('where').textContent).toBe('charts')
})

test('"Not now" with no page to go back to (opened straight from a link) goes to Today', () => {
  app(['/community'])
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(screen.getByTestId('where').textContent).toBe('today')
})

test('a stray Escape does not take the member off the page (only a tap on "Not now" leaves)', () => {
  app(['/community'])
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByTestId('where').textContent).toBe('community')
  expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
})

test('the agreement is still required: the card is the only way in, and it is labelled', () => {
  app(['/community'])
  expect(screen.getByRole('dialog', { name: 'Welcome to The Floor' })).toBeTruthy()
  expect(screen.getByRole('button', { name: /I agree/ })).toBeTruthy()
})

test('the backdrop stops at the tab bar (its bottom is the tab bar height), so every tab still takes a tap', () => {
  const css = readFileSync(join(process.cwd(), 'src/pages/community/Community.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = /\.ackBackdrop\s*\{([^}]*)\}/.exec(css)[1]
  expect(rule).toMatch(/bottom:\s*var\(--m-tabbar-h\b/)
  // and nothing after it puts the backdrop back over the bar
  expect(/inset:\s*0[^;]*;[^}]*bottom:/.test(rule)).toBe(true)
})
