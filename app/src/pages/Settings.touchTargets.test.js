// @vitest-environment node
// QA pass 3 (2026-12-21): on the live iPhone app about 150 Settings controls were under the 44 px finger floor
// (28 px choice pills, 18 px checkbox rows, 16 px voice radios, 26 px "Hear" buttons, 32-36 px fields, 20 px footer
// links). Settings.module.css lifts them on the touch tier (<= 1024 px, the phone and tablet apps). jsdom has no
// layout, so this rail reads the rule; the live measure is tools/mobile_audit.py and the QA pass-3 harness.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CSS = fs.readFileSync(path.join(HERE, 'Settings.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every `@media (max-width: 1024px) { ... }` body in the file (balanced braces). */
function touchBlocks(css) {
  const out = []
  let i = css.indexOf('@media (max-width: 1024px)')
  while (i !== -1) {
    const open = css.indexOf('{', i)
    let depth = 0
    let j = open
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++
      else if (css[j] === '}' && --depth === 0) break
    }
    out.push(css.slice(open + 1, j))
    i = css.indexOf('@media (max-width: 1024px)', j)
  }
  return out.join('\n')
}

const ruleFor = (body, selectorPart) => {
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(body))) if (m[1].includes(selectorPart)) return m[2]
  return null
}

describe('Settings controls are 44 px finger targets on the touch tier', () => {
  const body = touchBlocks(CSS)

  it('buttons, selects and text fields in a Settings page', () => {
    const r = ruleFor(body, '.content :where(button')
    expect(r).toMatch(/min-height:\s*var\(--tap-min,\s*44px\)/)
    const sel = body.slice(body.indexOf('.content :where(button'))
    expect(sel.slice(0, sel.indexOf('{'))).toMatch(/select/)
    expect(sel.slice(0, sel.indexOf('{'))).toMatch(/input:not\(\[type=checkbox\]\)/)
  })

  it('a checkbox or radio row is 44 tall, the voice "Hear" button and the footer links too', () => {
    // the 22 px box plus 11 px above and below makes its row 44 tall (no `:has()`: src/styles/hasOverBoardSubtree.test.js)
    expect(ruleFor(body, 'input[type=checkbox], input[type=radio]')).toMatch(/height:\s*22px[\s\S]*margin-block:\s*11px/)
    expect(body).not.toMatch(/:has\(/)
    expect(ruleFor(body, '.voicePlay')).toMatch(/min-width:\s*var\(--tap-min,\s*44px\)/)
    expect(ruleFor(body, '.footerLink')).toMatch(/min-height:\s*var\(--tap-min,\s*44px\)/)
  })

  it('a switch and a color swatch keep their drawn shape (zero-specificity :where, excluded)', () => {
    const sel = body.slice(body.indexOf('.content :where(button'))
    const head = sel.slice(0, sel.indexOf('{'))
    expect(head).toMatch(/:not\(\[role=switch\]\)/)
    expect(head).toMatch(/:not\(\[class\*=swatch\]\)/)
  })

  it('CONTROL: the desktop rules are untouched (the lift lives only inside the touch tier)', () => {
    const outside = CSS.replace(/@media \(max-width: 1024px\)\s*\{[\s\S]*?\n\}/g, '')
    expect(outside).not.toMatch(/\.content :where\(button/)
  })
})
