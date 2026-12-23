// Lane P (top-tier audit ROUND-2 §4): on a touch screen an alert's `/research/SYM` opens the ticker hub, the phone's
// stock page, whichever alert fired; a desktop window keeps the research page.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hubLinkHere, isTouchTier, researchToHub } from './hubLink'

const HERE = { pathname: '/breadth', search: '?tab=daily', hash: '' }

afterEach(() => { vi.unstubAllGlobals() })

describe('researchToHub', () => {
  it('maps exactly /research/SYM to the hub link', () => {
    expect(researchToHub('/research/NVDA')).toBe('/today?hub=NVDA')
    expect(researchToHub('/research/brk.b/')).toBe('/today?hub=BRK.B')
    expect(researchToHub('/research/%5EVIX')).toBe('/today?hub=%5EVIX')
  })
  it('leaves every deeper research path and every other link as it is', () => {
    for (const p of ['/research/NVDA?section=ai', '/research/NVDA/compare/AMD', '/research/', '/charts?sym=NVDA',
      '/research/not a ticker', '/research/%E0%A4%A', '/morning-wire', null, undefined]) {
      expect(researchToHub(p)).toBe(p)
    }
  })
})

describe('hubLinkHere on touch', () => {
  it('opens /research/SYM as the hub over the page the member is on', () => {
    expect(hubLinkHere('/research/NVDA', HERE, { touch: true })).toBe('/breadth?tab=daily&hub=NVDA')
  })
  it('keeps the research page on a desktop window', () => {
    expect(hubLinkHere('/research/NVDA', HERE, { touch: false })).toBe('/research/NVDA')
  })
  it('reads the touch tier from the window when not told', () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(max-width: 1024px)' }))
    expect(isTouchTier()).toBe(true)
    expect(hubLinkHere('/research/AMD', HERE)).toBe('/breadth?tab=daily&hub=AMD')
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect(isTouchTier()).toBe(false)
    expect(hubLinkHere('/research/AMD', HERE)).toBe('/research/AMD')
  })
  it('never throws when the window cannot answer', () => {
    expect(isTouchTier({ matchMedia: () => { throw new Error('x') } })).toBe(false)
    expect(isTouchTier(undefined)).toBe(false)
  })
})
