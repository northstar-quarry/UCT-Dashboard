// openExternal (iOS app program PR-11): the shell's system browser in the app, a new tab elsewhere.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openExternal } from './openExternal'

afterEach(() => { delete window.uctNative; vi.restoreAllMocks() })

describe('openExternal', () => {
  it('a browser opens a new tab with no opener', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    expect(await openExternal('https://example.com/a')).toBe('tab')
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })

  it('the app hands it to the shell and opens no tab', async () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['openExternal'], openExternal: vi.fn(async () => {}) }
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    expect(await openExternal('https://example.com/b')).toBe('native')
    expect(window.uctNative.openExternal).toHaveBeenCalledWith('https://example.com/b')
    expect(open).not.toHaveBeenCalled()
  })

  // The chart's news markers (StockChart.jsx) and the News tile open articles through here, so the phone app
  // shows them (a script's window.open is dropped by the iOS web view). Their own clicks are canvas events with no
  // DOM target, so the wire is pinned at the source.
  it('the chart news marker and the News tile open articles through it', () => {
    for (const f of ['components/StockChart.jsx', 'components/tiles/NewsFeed.jsx']) {
      const src = readFileSync(join(process.cwd(), 'src', f), 'utf8')
      expect(src, f).toMatch(/import \{ openExternal \} from '\.\.\/(?:\.\.\/)?lib\/openExternal'/)
    }
    const chart = readFileSync(join(process.cwd(), 'src', 'components/StockChart.jsx'), 'utf8')
    expect(chart).toMatch(/openExternal\(matching\._newsData\.url\)/)
    expect(chart).not.toMatch(/window\.open\(matching\._newsData\.url/)
  })
})
