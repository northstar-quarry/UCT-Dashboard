// App defect P3 (2026-12-20): in the iOS / Android app the tucked Compass dot (32 px, in the right gutter just above the
// tab bar) still covered UCT 20 row 8's chevron on iPhone and the edge of Today's Movers % on iPad: content runs to the
// screen edge there. Resting at its own corner, the tucked dot now DOCKS INTO THE TAB BAR's right corner (a 24 px dot
// centred on the bar's row, right of the More tab, where the bar draws nothing). A dragged orb tucks where it was put.
//
// ⛔ Structural: jsdom applies no stylesheet. Measured in the app's WebKit emulation (lane P captures): the dot's box
// against the tab bar and the More tab's icon and label, and the elements under it, on iPhone /uct-20 and iPad /today.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const CSS = readFileSync(join(SRC, 'components', 'voice', 'FloatingOrb.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
const JSX = readFileSync(join(SRC, 'components', 'voice', 'FloatingOrb.jsx'), 'utf8')
const TOKENS = readFileSync(join(SRC, 'styles', 'mobileTokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const flat = (s) => s.replace(/\s+/g, ' ')

describe('the tucked dot docks into the tab bar, in the app', () => {
  it('in the app, on touch, a docked tucked orb drops by the dock offset and shrinks to a 24 px dot at the 4 px edge', () => {
    const m = flat(CSS).match(/@media \(max-width: 1024px\) \{ :global\(html\[data-native\]\) \.orbCluster\.tuckedRight\.tuckDock \{ ([^}]*) \}/)
    expect(m, 'the dock rule sits in the touch block, under html[data-native]').toBeTruthy()
    expect(m[1]).toMatch(/transform: translate\(10px, var\(--orb-dock-y\)\) scale\(0\.375\)/)
  })

  it('the offset is the bar\'s half row + 24 px, and never more than the bar itself (0 wherever no bar shows)', () => {
    expect(flat(CSS)).toContain(':global(html[data-native]) { --orb-dock-y: min(var(--m-tabbar-h), calc(24px + var(--m-tabbar-row) / 2)); }')
    // the token it leans on is 0 outside touch and on the full-screen chart (styles/mobileTokens.css)
    expect(flat(TOKENS)).toMatch(/:root \{[^}]*--m-tabbar-h: 0px;/)
    expect(flat(TOKENS)).toMatch(/:root\[data-mobile-chart-shell\] \{ --m-tabbar-h: 0px;/)
  })

  it('the keyboard hides the bar: no dock then', () => {
    expect(flat(CSS)).toContain(':global(html[data-native][data-keyboard-open]) { --orb-dock-y: 0px; }')
  })

  it('only an orb at its own corner docks; a dragged one (pos) tucks where the member put it', () => {
    expect(JSX).toContain("${tucked && !pos ? styles.tuckDock : ''}")
  })
})
