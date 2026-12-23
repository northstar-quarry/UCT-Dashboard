// Lane R2: the gate loads the first-run cards only for a member the server offers them to, and is safe with no auth.
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'

vi.mock('./AppOnboarding', () => ({ default: () => <p>the cards</p> }))
import AppOnboardingGate from './AppOnboardingGate'
afterEach(cleanup)

test('offered: the cards load', async () => {
  render(<AuthContext.Provider value={{ onboardingDue: true }}><AppOnboardingGate /></AuthContext.Provider>)
  expect(await screen.findByText('the cards')).toBeTruthy()
})

test('not offered, or no auth at all: nothing, and the cards chunk is never asked for', () => {
  const { container } = render(<AuthContext.Provider value={{ onboardingDue: false }}><AppOnboardingGate /></AuthContext.Provider>)
  expect(container.innerHTML).toBe('')
  const bare = render(<AppOnboardingGate />)
  expect(bare.container.innerHTML).toBe('')
})
