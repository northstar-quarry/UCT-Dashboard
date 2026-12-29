// Phones and tablets always show a note widget's buttons (44 px). Laid over the block they hid its title row, for every
// kind but the two that had been fixed by name (found 2026-12-23 on the seven new ones). A chart's stand in a row of their
// own above its plot now, and every other card has one button, in a corner its head keeps free.
import fs from 'node:fs'
import path from 'node:path'
import { it, expect } from 'vitest'
import { pxOf } from '../../lib/testing/cssPx'

const read = (f) => fs.readFileSync(path.join(process.cwd(), 'src/pages', f), 'utf8').replace(/\r\n/g, '\n')
const NOTE = 'journal-2-0/components/notebook/'
/** The right padding of `.head` for a finger, with the padding of the box it stands in. */
const HEADS = [
  ['EmbedCard.module.css', '.head', null],
  ['FrozenList.module.css', '.head', '.root'],
  ['VisualEmbed.module.css', '.head', '.root'],
  ['widgets/SnapshotFrame.module.css', '.frame[data-held] .head', '.frame'],
]
const esc = (s) => s.replace(/[.[\]]/g, '\\$&')
it('on the touch tier a chart has its buttons in a row above the plot, a full tap high', () => {
  const css = read(`${NOTE}WidgetEmbedView.module.css`)
  const row = /\n\.headRow \{([^}]*)\}/.exec(css)[1]
  expect(row).toMatch(/position: static;/)
  expect(row).toMatch(/min-height: 44px;/)
  expect(css).toMatch(/@media \(max-width: 1024px\) \{(?:(?!\n\}\n)[\s\S])*\n {2}\.toolBtn \{[^}]*min-height: var\(--tap-min, 44px\);/)
})
it.each(HEADS)('%s: the head keeps the corner of the "…" free for a finger', (file, head, box) => {
  const css = read(`${NOTE}${file}`)
  const small = css.slice(css.indexOf('@media (max-width: 1024px)'))
  const right = pxOf(new RegExp(`\\n\\s*${esc(head)} \\{([^}]*padding-right:[^}]*)\\}`).exec(small)[1], 'padding-right')
  // The narrowest side its box has at any width.
  const sides = box ? [...css.matchAll(new RegExp(`\\n\\s*${esc(box)} \\{([^}]*padding:[^}]*)\\}`, 'g'))].map((m) => pxOf(m[1], 'padding-right')) : [0]
  expect(sides.length).toBeGreaterThan(0)
  const corner = pxOf(/\n {2}\.corner \{([^}]*right:[^}]*)\}/.exec(read(`${NOTE}WidgetEmbedView.module.css`))[1], 'right')
  expect(right + Math.min(...sides)).toBeGreaterThanOrEqual(corner + 44)
})
it("a saved copy's date is not among what a narrow widget sheds", () => {
  const css = read('charts/widgets/NewHighsLowsWidget.module.css')
  expect(css).toMatch(/@container \(max-width: 430px\) \{ \.asof \{ display: none; \} \}/)   // CONTROL: the live clock is
  expect(css).toMatch(/\n\.stamp \{/)
  expect(css).not.toMatch(/\.stamp[^{]*\{ display: none/)
})
