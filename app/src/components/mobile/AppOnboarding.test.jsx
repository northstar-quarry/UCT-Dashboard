// Lane R2: the phone app's first-run cards. Who sees them (the server's word, for THIS member, never a seeded one),
// that the system notification prompt only ever follows a press on the card that explains it, that Face ID is offered
// only where the device can do it, and that Skip / finishing ends them for good on every device.
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ value: {} }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth.value }))
const setPref = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ setPref }) }))
const flags = vi.hoisted(() => ({ set: new Set(), toggle: null }))
vi.mock('../../hooks/useFlagged', async () => {
  const { useState } = await import('react')
  return {
    useFlagged: () => {
      const [, bump] = useState(0)
      flags.toggle = flags.toggle || vi.fn()
      return {
        isFlagged: (s) => flags.set.has(s),
        toggle: (s) => { flags.toggle(s); if (flags.set.has(s)) flags.set.delete(s); else flags.set.add(s); bump((n) => n + 1) },
      }
    },
  }
})
const push = vi.hoisted(() => ({ offer: vi.fn(), enable: vi.fn() }))
vi.mock('../settings/AppPushRow', () => ({ appPushOffer: () => push.offer(), enableAppPush: (w) => push.enable(w) }))
const native = vi.hoisted(() => ({ caps: new Set(), avail: vi.fn(), setLock: vi.fn() }))
vi.mock('../../lib/nativeBridge', async (orig) => ({
  ...(await orig()),
  hasNativeCapability: (c) => native.caps.has(c),
  getBiometricAvailability: () => native.avail(),
  setBiometricLock: (on) => native.setLock(on),
  haptic: () => {},
}))

import AppOnboarding, { ONBOARDING_PREF, CHECK_WAIT_MS } from './AppOnboarding'
import { isFirstRunStageHeld } from '../firstRun/firstRunStage'

const MEMBER = { id: 'u-new', email: 'new@example.test' }
beforeEach(() => {
  auth.value = { user: MEMBER, onboardingDue: true, authProvisional: false }
  setPref.mockReset()
  flags.set = new Set()
  flags.toggle = vi.fn()
  push.offer.mockReset().mockResolvedValue({ offer: false })
  push.enable.mockReset().mockResolvedValue({ state: 'on', text: '' })
  native.caps = new Set()
  native.avail.mockReset().mockResolvedValue({ available: true, biometryType: 2 })
  native.setLock.mockReset().mockResolvedValue({ on: true })
  localStorage.clear()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const cards = () => screen.findByTestId('app-onboarding')
const step = () => screen.getByTestId('app-onboarding').getAttribute('data-step')

test.each([
  ['the server does not offer it', { onboardingDue: false }],
  ['the member is only seeded from an older answer', { authProvisional: true }],
  ['nobody is signed in', { user: null }],
])('nothing shows when %s', async (_why, patch) => {
  auth.value = { ...auth.value, ...patch }
  render(<AppOnboarding />)
  await act(async () => {})
  expect(screen.queryByTestId('app-onboarding')).toBeNull()
  expect(push.offer).not.toHaveBeenCalled()
})

test('this device already finished them: nothing shows, even while a stale answer still offers them', async () => {
  localStorage.setItem(`uct.appOnboarding.done.${MEMBER.id}`, '1')
  render(<AppOnboarding />)
  await act(async () => {})
  expect(screen.queryByTestId('app-onboarding')).toBeNull()
})

test('Skip ends them for good: the account preference, this device, and the first-run stage is released', async () => {
  render(<AppOnboarding />)
  await cards()
  expect(step()).toBe('welcome')
  expect(isFirstRunStageHeld()).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
  expect(screen.queryByTestId('app-onboarding')).toBeNull()
  expect(setPref).toHaveBeenCalledWith(ONBOARDING_PREF, 'done')
  expect(localStorage.getItem(`uct.appOnboarding.done.${MEMBER.id}`)).toBe('1')
  expect(isFirstRunStageHeld()).toBe(false)
})

test('Escape (or Back) is a skip too', async () => {
  render(<AppOnboarding />)
  await cards()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByTestId('app-onboarding')).toBeNull()
  expect(setPref).toHaveBeenCalledWith(ONBOARDING_PREF, 'done')
})

test('the walk: tickers go on the Flagged list; with push live the prompt waits for the button; Face ID last', async () => {
  push.offer.mockResolvedValue({ offer: true })
  native.caps = new Set(['biometric'])
  render(<AppOnboarding />)
  await cards()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(step()).toBe('watch')
  fireEvent.click(screen.getByRole('button', { name: 'NVDA' }))
  expect(flags.toggle).toHaveBeenCalledWith('NVDA')
  expect(screen.getByRole('button', { name: 'NVDA' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('1 on your list')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(step()).toBe('alerts')
  // ⛔ explained BEFORE the system asks: reaching the card asks nothing; only the press does
  expect(push.enable).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
  await screen.findByText('Notifications are on.')
  expect(push.enable).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(step()).toBe('lock')
  expect(screen.getByRole('heading', { name: 'Lock UCT with Face ID' })).toBeTruthy()
  expect(native.setLock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Use Face ID' }))
  await screen.findByText('Face ID is on.')
  expect(native.setLock).toHaveBeenCalledWith(true)
  expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Start using UCT' }))
  expect(setPref).toHaveBeenCalledWith(ONBOARDING_PREF, 'done')
  expect(screen.queryByTestId('app-onboarding')).toBeNull()
})

test('push not live (today: APP_PUSH_ENABLED off) or no Face ID: no button that could ask, and three cards', async () => {
  native.avail.mockResolvedValue({ available: false })
  native.caps = new Set(['biometric'])
  render(<AppOnboarding />)
  await cards()
  expect(screen.getByRole('list', { name: 'Step 1 of 3' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(step()).toBe('alerts')
  expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull()
  expect(screen.getByText('You can turn on notifications any time in Settings.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Start using UCT' })).toBeTruthy()
})

test('a refused or dismissed system prompt says so, and the card still moves on', async () => {
  push.offer.mockResolvedValue({ offer: true })
  push.enable.mockResolvedValue({ state: 'dismissed', text: 'Notifications stay off until you allow them.' })
  render(<AppOnboarding />)
  await cards()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }))
  await screen.findByText('Notifications stay off until you allow them.')
  expect(screen.getByRole('button', { name: 'Start using UCT' })).toBeTruthy()
})

test('a device check that never answers does not hold the member: the cards show without it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  push.offer.mockReturnValue(new Promise(() => {}))
  native.caps = new Set(['biometric'])
  native.avail.mockReturnValue(new Promise(() => {}))
  render(<AppOnboarding />)
  await act(async () => {})
  expect(screen.queryByTestId('app-onboarding')).toBeNull()   // nothing half-built paints while they are asked
  await act(async () => { vi.advanceTimersByTime(CHECK_WAIT_MS) })
  vi.useRealTimers()
  await waitFor(() => expect(screen.getByTestId('app-onboarding')).toBeTruthy())
  expect(screen.getByRole('list', { name: 'Step 1 of 3' })).toBeTruthy()
})
