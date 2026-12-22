// Settings > Sign out shows which version this is (top-tier audit #14).
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import AppVersion, { builtLabel, versionLines } from './AppVersion'

describe('app version line', () => {
  it('names the website build by its own build stamp, in UTC', () => {
    expect(builtLabel('2026-12-22T17:14:05Z')).toBe('Dec 22, 2026, 17:14 UTC')
    expect(builtLabel('')).toBe('')
    expect(builtLabel('nope')).toBe('')
    expect(versionLines({ builtAt: '' })).toEqual(['Website development build'])
  })

  it('inside an app, the app version comes first, from the shell', async () => {
    render(<AppVersion builtAt="2026-12-22T17:14:05Z" readNative={async () => ({ platform: 'ios', appVersion: '1.4.0' })} />)
    await waitFor(() => expect(screen.getByText('iPhone and iPad app 1.4.0')).toBeInTheDocument())
    expect(screen.getByText('Website build of Dec 22, 2026, 17:14 UTC')).toBeInTheDocument()
  })

  it('in a browser (no shell) only the website build shows', async () => {
    const { container } = render(<AppVersion builtAt="2026-12-22T17:14:05Z" readNative={async () => null} />)
    await waitFor(() => expect(container.querySelector('[data-app-version]').children).toHaveLength(1))
  })
})
