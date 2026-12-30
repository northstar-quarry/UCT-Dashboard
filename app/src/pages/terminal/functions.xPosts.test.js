// The terminal's posts code (TWT) inside the phone apps: it is not registered there (functions.js, lib/xPosts.js), so
// nothing that lists, suggests or resolves a code can offer it, and typing it answers like any code that does not
// exist. A browser is the control: TWT is everything it was.
//
// The registry decides when its module is first run, as the page does (the app's bridge is set before any page
// script), so each case loads a fresh copy of the modules with the bridge already in place.
import { afterEach, describe, expect, it, vi } from 'vitest'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const ANDROID = { ...IOS, platform: 'android' }

afterEach(() => {
  delete window.uctNative
  delete window.uctDesktop
  vi.resetModules()
})

async function terminal(bridge) {
  if (bridge) Object.assign(window, bridge)
  vi.resetModules()
  const fns = await import('./functions')
  const { toolGroups } = await import('./panels/toolsModel')
  const { default: parseCommand } = await import('./parseCommand')
  const codes = fns.FUNCTIONS.map((f) => f.code)
  const tools = toolGroups({ auth: null }).flatMap((g) => g.tools.map((t) => t.code))
  return { ...fns, codes, tools, parseCommand }
}

describe('TWT, the terminal code for posts from X', () => {
  it('CONTROL, in a browser: a code, a tool, found by its plain words, and NVDA TWT runs it', async () => {
    const t = await terminal()
    expect(t.codes).toContain('TWT')
    expect(t.BY_CODE.TWT.ticker.panel).toBe('Twt')
    expect(t.isCode('twt')).toBe(true)
    expect(t.variantFor('TWT', true).variant.panel).toBe('Twt')
    expect(t.tools).toContain('TWT')
    expect(t.codesForWords('twitter')).toContain('TWT')
    expect(t.suggest('TWT')).toContain('TWT')
    expect(t.parseCommand('NVDA TWT')).toMatchObject({ ok: true, type: 'function', code: 'TWT', sym: 'NVDA' })
  })

  it('CONTROL: in the desktop app too', async () => {
    const t = await terminal({ uctDesktop: { bridgeVersion: 1, capabilities: [] } })
    expect(t.codes).toContain('TWT')
    expect(t.tools).toContain('TWT')
  })

  it.each([['the iPhone app', IOS], ['the Android app', ANDROID]])('inside %s: not a code, not a tool, not suggested, not found by any word', async (_name, bridge) => {
    const t = await terminal({ uctNative: bridge })
    expect(t.codes).not.toContain('TWT')
    expect(t.BY_CODE.TWT).toBeUndefined()
    expect(t.isCode('TWT')).toBe(false)
    expect(t.variantFor('TWT', true)).toEqual({ variant: null, reason: 'unknown' })
    expect(t.tools).not.toContain('TWT')
    for (const word of ['twitter', 'tweets', 'social', 'posts']) expect(t.codesForWords(word, 10)).not.toContain('TWT')
    expect(t.suggest('TWT', 50)).not.toContain('TWT')
    expect(t.parseCommand('NVDA TWT')).not.toMatchObject({ type: 'function', code: 'TWT' })
  })

  it('inside the app nothing else left the registry: the same codes, in the same order, without TWT', async () => {
    const web = (await terminal()).codes
    const app = (await terminal({ uctNative: IOS })).codes
    expect(web.length).toBeGreaterThan(100)
    expect(app).toEqual(web.filter((c) => c !== 'TWT'))
  })
})
