// The panel harness (testing/panelHarness.jsx) mounts as an already-welcomed member: no 900 ms first-visit "typing" before
// the first message. setupPanel({ firstVisit: true }) keeps the first-visit path. The first-visit welcome's own pins live in
// agentWelcome.test.jsx (no harness). These pins make the harness default observable: a wrong key (another member id, a typo)
// brings the first-visit welcome back on every mount, and (a) goes red instead of only making every panel suite slow again.
import { it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const FULL = /full-time trading assistant/

it('(a) default: right after mount, no welcome typing and no first-visit welcome; the short greeting is on screen', () => {
  const p = setupPanel()
  p.mount(...FOUR())
  expect(screen.queryByTestId('agent-typing')).toBeNull()
  expect(screen.queryByText(FULL)).toBeNull()
  expect(screen.getByTestId('agent-welcome').textContent).toMatch(/What can I help you with\?/)
})

it('(b) firstVisit: true → the first-visit typing, then the full welcome', async () => {
  const p = setupPanel({ firstVisit: true })
  p.mount(...FOUR())
  expect(screen.getByTestId('agent-typing').textContent).toMatch(/UCT Agent is typing/)
  expect(screen.queryByTestId('agent-welcome')).toBeNull()                 // the bubble arrives whole
  await waitFor(() => expect(screen.getByText(FULL)).toBeTruthy(), { timeout: 3000 })
  await waitFor(() => expect(screen.queryByTestId('agent-typing')).toBeNull(), { timeout: 3000 })   // (the composer line follows the bubble by a render)
})
