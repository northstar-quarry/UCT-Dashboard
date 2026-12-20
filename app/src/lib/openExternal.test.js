// openExternal (iOS app program PR-11): the shell's system browser in the app, a new tab elsewhere.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openExternal } from './openExternal'

afterEach(() => { delete window.uctNative; vi.restoreAllMocks() })

describe('openExternal', () => {
  it('a browser opens a new tab with no opener', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    expect(await openExternal('https://example.com/a')).toBe('tab')
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener')
  })

  it('the app hands it to the shell and opens no tab', async () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['openExternal'], openExternal: vi.fn(async () => {}) }
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    expect(await openExternal('https://example.com/b')).toBe('native')
    expect(window.uctNative.openExternal).toHaveBeenCalledWith('https://example.com/b')
    expect(open).not.toHaveBeenCalled()
  })
})
