// Settings redesign (owner's pick B, 2026-12-06): /settings with no section opens the overview home; the old section
// names still land somewhere sensible, because Support, the Landing footer and the agent link to them.
import { describe, it, expect } from 'vitest'
import { resolveSection, SECTION_ALIASES } from './sectionRoute'

const IDS = ['account', 'billing', 'notifications', 'privacy', 'appearance', 'charts', 'alerts', 'compass', 'study', 'connections']

describe('resolveSection', () => {
  it('no section: the overview home', () => {
    expect(resolveSection(null, IDS)).toBe('home')
    expect(resolveSection('', IDS)).toBe('home')
  })
  it('a real section opens itself', () => {
    expect(resolveSection('charts', IDS)).toBe('charts')
    expect(resolveSection('connections', IDS)).toBe('connections')
  })
  it('the retired names forward: Preferences held alert sounds, Data & Legal held privacy', () => {
    expect(resolveSection('preferences', IDS)).toBe('notifications')
    expect(resolveSection('legal', IDS)).toBe('privacy')
  })
  it('a name that is neither: the home, never a blank page', () => {
    expect(resolveSection('nope', IDS)).toBe('home')
  })
  it('every alias points at a section that exists', () => {
    for (const to of Object.values(SECTION_ALIASES)) expect(IDS).toContain(to)
  })
})
