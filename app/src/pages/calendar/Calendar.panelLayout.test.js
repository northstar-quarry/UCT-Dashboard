// Calendar in a Terminal board panel on a phone (2026-12-21). The board fixes the panel's height, the
// calendar header stacks to ~400 px at 390 wide, and `.body` (its own scroller) got the leftover: 37 px,
// all of it under the sticky day header, so no row could be tapped. The fix: in a panel, the page is a
// `calPanel` container, and when that container is narrow `.body` stops being a scroller, so the whole
// calendar scrolls in the panel's own `.panelBody`.
//
// The layout itself is railed in a real browser (tests/test_terminal_calendar_panel_layout.py). This rail
// runs in every CI lane and holds the WIRING that browser harness takes as given: the page reads the
// panel context, every page branch carries the class, and the CSS still names the container it queries.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const JSX = fs.readFileSync(path.resolve(HERE, '../Calendar.jsx'), 'utf8')
const CARD_BITS = fs.readFileSync(path.resolve(HERE, 'cardBits.jsx'), 'utf8')
const CSS = fs.readFileSync(path.resolve(HERE, 'Calendar.module.css'), 'utf8').replace(/\r\n/g, '\n')

describe('Calendar page in a Terminal panel', () => {
  it('adds pageInPanel only inside a panel', () => {
    expect(JSX).toMatch(/import \{[^}]*\buseInTerminalPanel\b[^}]*\} from '\.\.\/components\/terminal\/terminalPanel'/)
    expect(JSX).toMatch(/const pageClass = useInTerminalPanel\(\) \? `\$\{styles\.page\} \$\{styles\.pageInPanel\}` : styles\.page/)
  })

  it('puts the class on every page branch (loading, error, out of range, loaded)', () => {
    expect(JSX.match(/<div className=\{pageClass\}>/g) || []).toHaveLength(4)
    expect(JSX).not.toMatch(/<div className=\{styles\.page\}>/)
  })

  it('declares the container and the narrow-panel body rule', () => {
    expect(CSS).toMatch(/\.pageInPanel\s*\{\s*container:\s*calPanel\s*\/\s*inline-size;\s*\}/)
    const m = CSS.match(/@container calPanel \(max-width: 640px\) \{\s*\.body \{([^}]*)\}/)
    expect(m, 'the @container calPanel (max-width: 640px) { .body { ... } } rule').not.toBeNull()
    expect(m[1]).toMatch(/overflow:\s*visible;/)
    expect(m[1]).toMatch(/max-height:\s*none;/)
  })

  it('keeps the chip lead word in its own span (a phone hides it; the browser rail lays out that markup)', () => {
    expect(CARD_BITS).toMatch(/<span className=\{styles\.dateMovedLead\}>date <\/span>moved \{fmtShort\(moved\.from\)\}/)
    expect(CSS).toMatch(/@media \(max-width: 640px\) \{[^}]*\.dtCompany \{ flex-wrap: wrap;/)
  })
})
