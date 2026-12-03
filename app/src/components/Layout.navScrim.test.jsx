// app/src/components/Layout.navScrim.test.jsx
//
// The nav scrim (the dim behind the hovered-open sidebar) is keyed by a SIBLING combinator,
// `nav[data-testid="nav-sidebar"]:hover ~ .navScrim`, never by `.shell:has(nav:hover) .navScrim`.
// Rig run 46967344880's pan trace: with the :has() on the app shell, a text node replaced ANYWHERE in the
// app re-checked it, and each re-check restyled 4,632 elements (~95 ms at 4x), 109 times in one pan.
// Local repro on the built CSS (headless Chromium): 6,510 elements per insert as built, 17 with this rule.
//
// A sibling combinator only works while the nav and the scrim are children of ONE parent, the nav first.
// This rail holds the rendered shell to that, and the stylesheet to the rule (styles/hasOverBoardSubtree.test.js
// keeps any :has() off the shell for good).
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderWithProviders } from '../test-utils'
import Layout from './Layout'

const CSS = readFileSync(join(process.cwd(), 'src/components/Layout.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('the nav scrim follows the sidebar by a sibling combinator', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('the rendered shell: the nav and the scrim share a parent, the nav first, so `nav:hover ~ .navScrim` reaches it', () => {
    renderWithProviders(<Layout><div>page</div></Layout>)
    const nav = document.querySelector('nav[data-testid="nav-sidebar"]')
    const scrim = document.querySelector('[class*="navScrim"]')
    expect(nav, 'the sidebar nav renders').not.toBeNull()
    expect(scrim, 'the scrim renders').not.toBeNull()
    expect(scrim.parentElement).toBe(nav.parentElement)
    expect(nav.compareDocumentPosition(scrim) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // the selector the stylesheet uses, with the module class as jsdom sees it
    expect(document.querySelector('nav[data-testid="nav-sidebar"] ~ [class*="navScrim"]')).toBe(scrim)
  })

  it('the stylesheet: the desktop-only sibling rule shows it, and no :has() is left in the shell module', () => {
    const desktop = CSS.slice(CSS.indexOf('@media (min-width: 1025px)', CSS.indexOf('.navScrim')))
    expect(desktop).toMatch(/nav\[data-testid="nav-sidebar"\]:hover ~ \.navScrim\s*\{\s*opacity:\s*1;/)
    expect(CSS).not.toMatch(/:has\(/)
  })
})
