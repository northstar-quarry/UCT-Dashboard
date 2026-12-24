// Phones and tablets always show a note widget's buttons (44 px). Laid over the block they hid its title row, for every
// kind but the two that had been fixed by name (found 2026-12-23 on the seven new ones). One rule covers every kind.
import fs from 'node:fs'
import path from 'node:path'
import { it, expect } from 'vitest'

const read = (f) => fs.readFileSync(path.join(process.cwd(), 'src/pages', f), 'utf8').replace(/\r\n/g, '\n')
it('on the touch tier the buttons are a row above the widget, whatever its kind', () => {
  expect(read('journal-2-0/components/notebook/WidgetEmbedView.module.css'))
    .toMatch(/@media \(max-width: 1024px\), \(hover: none\) \{(?:(?!\n\}\n)[\s\S])*\n {2}\.frame:not\(\.annotating\) \.toolbar \{\n {4}position: static;/)
})
it("a saved copy's date is not among what a narrow widget sheds", () => {
  const css = read('charts/widgets/NewHighsLowsWidget.module.css')
  expect(css).toMatch(/@container \(max-width: 430px\) \{ \.asof \{ display: none; \} \}/)   // CONTROL: the live clock is
  expect(css).toMatch(/\n\.stamp \{/)
  expect(css).not.toMatch(/\.stamp[^{]*\{ display: none/)
})
