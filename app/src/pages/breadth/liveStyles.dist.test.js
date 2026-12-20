/**
 * Two live-breadth style rules that are only checkable in the BUILT CSS.
 *
 * CSS modules hash class names, so a rule's real selector — and its specificity
 * against another rule — only exists after the build. Both facts below were
 * invisible to every component test and one of them shipped as a real defect
 * that a browser caught.
 *
 * Runs against `app/dist`; skips when there is no build, so it never blocks a
 * bare checkout. Related: user memory `lesson_css_modules_hashes_not_arguments`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist/assets')

/** EVERY built CSS file whose text matches `match`, in a fixed (sorted) order.
 *
 * ⛔ It returned the FIRST match in `readdirSync` order, and the chunk names are content hashes: which file came
 * first changed with any unrelated CSS edit, so a regex that two chunks satisfy (`_items_`) read a different
 * module's rule from one build to the next (a local-only red, Lane L4 2026-12-20). Every matching file is
 * checked now, so the answer cannot depend on the order the directory lists them in. */
function cssAll(match) {
  if (!fs.existsSync(DIST)) return []
  return fs.readdirSync(DIST).filter(f => f.endsWith('.css')).sort()
    .map(f => fs.readFileSync(path.join(DIST, f), 'utf8'))
    .filter(text => match.test(text))
}

/** The declaration block for the first selector matching `re`. */
function block(text, re) {
  const m = re.exec(text)
  if (!m) return null
  const open = text.indexOf('{', m.index)
  return text.slice(open + 1, text.indexOf('}', open))
}

describe('built live-breadth CSS', () => {
  it('never paints a background on the live row’s data cells', () => {
    // THE defect a browser found: `.liveRow td` is (0,1,1) and outranks the
    // `.bgG3`/`.bgR1` tier classes at (0,1,0), so a background here silently
    // flattens the Monitor's entire heat map — which is the language of that
    // table. Every class was still correctly applied, so only the computed
    // style ever disagreed. Unassertable in jsdom; pinned here instead.
    const files = cssAll(/_liveRow_[a-z0-9]+_\d+ td\s*\{/)
    if (!fs.existsSync(DIST)) return expect(true).toBe(true)   // no build present
    expect(files.length, 'a build without the Monitor live row rule').toBeGreaterThan(0)
    for (const text of files) {
      const decls = block(text, /_liveRow_[a-z0-9]+_\d+ td\s*\{/)
      expect(decls).toBeTruthy()
      expect(decls).not.toMatch(/(^|;)\s*background\s*:/)
      expect(decls).not.toMatch(/(^|;)\s*background-color\s*:/)
      // The row still has to read as live — via its own cell, not a wash.
      expect(text).toMatch(/_liveRow_[a-z0-9]+_\d+ ._dateCell_[a-z0-9]+_\d+\{[^}]*background/)
    }
  })

  // ⚰️ The two session-strip rails ("two phone readings on ONE row", "two readings on a phone") pinned
  // LiveSessionStrip.module.css, which the Breadth Today redesign removed (62d083b5f8, 2026-12-03). With the
  // strip gone they read whichever other chunk had an `_items_` / `_strip_` class first in directory order:
  // a green or a red decided by hash order, never by the strip. Removed with the component they guarded.
})
