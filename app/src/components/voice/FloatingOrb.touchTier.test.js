// Phone UX audit #6 (2026-12-27 audit, fixed 2026-12-29): two things the audit saw on a phone and an iPad.
//
//   1. "Meet Compass" was a band across the page (full width on a phone). On touch it is a small tip anchored above
//      the orb, with a pointer at it.
//   2. The orb covered the right-hand column. The tab-bar dock (P3, 2026-12-20) was keyed on the phone APPS, and the
//      audit ran in a BROWSER, which kept the edge tuck: a 28 px sliver of the 64 px orb just above the tab bar. The
//      dock is the touch tier's now: every shell at this width gets it, by WIDTH, with no platform name.
//
// ⛔ Structural: jsdom applies no stylesheet. The drawn page is looked at in the pull request's WebKit screenshots.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const read = (...p) => readFileSync(join(SRC, ...p), 'utf8')
const flat = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const CSS = flat(read('components', 'voice', 'FloatingOrb.module.css'))
const JSX = read('components', 'voice', 'FloatingOrb.jsx')
/** The bodies of the file's `@media (max-width: 1024px) { … }` blocks, each one whole. */
const touchBlocks = [...CSS.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1])
const touch = touchBlocks.join(' ')
/** The touch-tier rules that name no platform: what a browser at this width gets. */
const tierOnly = touchBlocks.filter((b) => !b.includes('data-native')).join(' ')
/** The body of `selector { … }` in `css` (the first rule with exactly that selector). */
const rule = (css, selector) => {
  const at = css.indexOf(`${selector} {`)
  return at < 0 ? null : css.slice(at + selector.length + 2, css.indexOf('}', at)).trim()
}

describe('"Meet Compass" on touch is a small tip anchored above the orb', () => {
  const tip = [...tierOnly.matchAll(/(?:^| )\.coachmark \{([^}]*)\}/g)].map((m) => m[1]).join(' ')

  it('it hugs the orb\u2019s corner instead of running the width of a phone', () => {
    expect(tip).toMatch(/left: auto;/)                              // (the phone rule set left: 12px; right: 12px)
    expect(tip).toMatch(/right: 14px;/)                             // the orb's own right edge on touch
    expect(rule(tierOnly, '.orbCluster'), 'the orb is 14 px from the edge on touch').toMatch(/right: 14px;/)
    expect(tip).toMatch(/width: min\(312px, calc\(100vw - 28px\)\);/)
  })

  it('it sits above the orb, and a pointer under it points down at the orb', () => {
    // orb: bottom 12 px + the bar, 64 px tall -> its top is at 76 px; the tip's bottom is above that
    const orbBottom = Number(/\.orbCluster \{ bottom: calc\((\d+)px \+ var\(--m-float-base\)\); \}/.exec(touch)?.[1])
    const tipBottom = Number(/\.coachmark \{ bottom: calc\((\d+)px \+ var\(--m-float-base\)\); \}/.exec(touch)?.[1])
    expect(rule(CSS, '.orb')).toMatch(/width: 64px; height: 64px;/)
    expect(tipBottom).toBeGreaterThan(orbBottom + 64)
    const pointer = rule(tierOnly, '.coachmark::after')
    expect(pointer, 'the pointer').not.toBeNull()
    expect(pointer).toMatch(/position: absolute;/)
    expect(pointer).toMatch(/transform: rotate\(45deg\);/)
    // centred over the orb: the orb's centre is 14 + 32 px in from the screen edge, the tip's right edge is at 14 px
    const [right, size] = [/right: (\d+)px;/.exec(pointer)?.[1], /width: (\d+)px;/.exec(pointer)?.[1]].map(Number)
    expect(right + size / 2).toBe(32)
    // the pointer reaches below the tip, and stops short of the orb
    const below = -Number(/bottom: (-\d+)px;/.exec(pointer)?.[1])
    expect(below).toBeGreaterThan(0)
    expect(tipBottom - below).toBeGreaterThan(orbBottom + 64)
  })

  it('it is still out of the page flow, in the orb\u2019s layer on touch', () => {
    expect(tip).not.toMatch(/position:|margin/)
    expect(touch).toMatch(/\.coachmark \{ z-index: var\(--z-fab\); \}/)
  })

  it('one clause shorter on touch; the whole sentence above 1024 px', () => {
    expect(JSX).toContain('<span className={styles.coachWideOnly}> — markets, setups, and your journal, all by voice.</span>')
    expect(JSX).toContain('<span className={styles.coachTouchOnly}>. Press and hold it for Train Me, specialists and more.</span>')
    expect(tierOnly).toMatch(/\.coachWideOnly \{ display: none; \}/)
    // CONTROL: nothing hides the long clause outside the touch tier, and the touch-only clause is hidden there
    const outside = touchBlocks.reduce((css, b) => css.replace(b, ' '), CSS)
    expect(outside).not.toMatch(/\.coachWideOnly/)
    expect(outside).toMatch(/\.coachTouchOnly \{ display: none; \}/)
  })
})

describe('the resting orb docks into the tab bar on the whole touch tier, not only in the apps', () => {
  const APP = ':global(html[data-native]) .orbCluster.tuckedRight.tuckDock'
  const TIER = '.orbCluster.tuckedRight.tuckDock'
  const tierDock = [...tierOnly.matchAll(/(?:^| )\.orbCluster\.tuckedRight\.tuckDock \{([^}]*)\}/g)].map((m) => m[1].trim())

  it('a rule for every shell at this width: no platform name in its selector', () => {
    expect(tierDock).toHaveLength(1)
    expect(tierDock[0]).toMatch(/transform: translate\(10px, var\(--orb-dock-y\)\) scale\(0\.375\);/)
    expect(tierDock[0]).toMatch(/transform-origin: right bottom;/)
  })

  it('the same dot as the apps\u2019: the same transform, the same offset, the same hit area', () => {
    const app = rule(touch, APP)
    expect(app, 'the apps\u2019 dock rule (FloatingOrb.tabBarDock.test.js)').not.toBeNull()
    const transform = (body) => /transform: ([^;]+);/.exec(body)?.[1]
    expect(transform(tierDock[0])).toBe(transform(app))
    const offset = (sel) => /--orb-dock-y: ([^;]+);/.exec(rule(touch, sel) || '')?.[1]
    expect(offset(':global(html)')).toBeTruthy()
    expect(offset(':global(html)')).toBe(offset(':global(html[data-native])'))
    expect(offset(':global(html[data-keyboard-open])')).toBe('0px')         // the keyboard hides the bar
    expect(rule(tierOnly, `${TIER} .orb::after`)).toBe(rule(touch, `${APP} .orb::after`))
    expect(rule(tierOnly, `${TIER} .orb::after`)).toMatch(/height: calc\(var\(--tap-min, 44px\) \/ 0\.375\);/)
  })

  it('the tab bar it docks into is drawn at this width in every shell', () => {
    const bar = flat(read('components', 'mobile', 'AppTabBar.module.css'))
    expect(bar).not.toContain('data-native')
    expect(bar).toMatch(/@media \(max-width: 1024px\) \{ \.bar \{[^}]*display: flex;/)
  })

  it('only an orb at its own corner docks (a dragged one tucks where the member put it)', () => {
    expect(JSX).toContain("${tucked && !pos ? styles.tuckDock : ''}")
    expect(tierOnly).not.toMatch(/\.orbCluster\.tuckedRight \{|\.orbCluster\.tuckedLeft \{/)
  })

  it('CONTROL: above 1024 px the edge tuck is as it was', () => {
    expect(CSS).toMatch(/\.orbCluster\.tuckedRight \{ transform: translateX\(calc\(100% - 14px\)\); opacity: 0\.7; \}/)
    expect(CSS).toMatch(/@media \(min-width: 1025px\) and \(prefers-reduced-motion: no-preference\) \{ \.orbCluster\.tuckedRight\.tuckDock \{ transform: translateX\(calc\(100% \+ 4px\)\); \} \}/)
  })
})
