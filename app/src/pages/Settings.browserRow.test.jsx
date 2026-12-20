// App defect D9 (2026-12-19): inside the phone app the browser-permission row ("This browser cannot show
// notifications") is not shown; the app's own push row answers. A browser keeps it.
import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'

let inApp = false
vi.mock('../lib/nativeBridge', async (orig) => ({ ...(await orig()), isMobileApp: () => inApp }))

const { BrowserAlertsRow } = await import('./Settings')

afterEach(() => { inApp = false })

test('a browser shows the notification permission row', () => {
  render(<BrowserAlertsRow />)
  expect(screen.getByText('Notifications on this browser')).toBeTruthy()
})

test('the phone app does not show it', () => {
  inApp = true
  const { container } = render(<BrowserAlertsRow />)
  expect(container.textContent).not.toMatch(/browser/i)
})
