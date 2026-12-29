// A list that is given the keyboard as it opens is never `visibility: hidden` until it is placed: it is transparent.
// With "reduce motion" on, the app's `*` rule (tokens.css) makes a transition of every change of style, in the list and in each of its
// rows. At the start of one from hidden to visible they still count as hidden, and the browser gives no focus to what is hidden: for
// those members its arrow keys and Escape did nothing.
import { expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const SRC = resolve(globalThis.process.cwd(), 'src')
const read = (path) => readFileSync(resolve(SRC, path), 'utf8')
const PLACES = ['pages/journal-2-0', 'components/chart', 'components/mobile', 'pages/charts/widgets']
// Hidden until placed, and give nothing in themselves the keyboard as they open; or keep asking until it is taken.
const FINE = {
  'components/chart/ChartDrawingOverlay.jsx': 'the menu of a drawing; the field that takes the keyboard is the note typed on the chart',
  'components/chart/ChartSettingsModal.jsx': 'the Reset button beside a slider: it keeps its place while there is nothing to reset',
  'components/mobile/ContextPopover.jsx': 'asks again until the row has it',
  'pages/charts/widgets/ScatterWidget.jsx': 'asks a frame later',
  'pages/journal-2-0/components/notebook/ThesisChip.jsx': 'gives the keyboard back to its button',
}
const hides = (code) => /visibility: (?:'hidden'|[\w.]+ \? 'visible' : 'hidden')/.test(code)
const takes = (code) => /\.focus\(/.test(code)

it('is transparent until it is placed, never hidden', () => {
  const files = PLACES.flatMap((dir) => readdirSync(resolve(SRC, dir), { recursive: true }).map((f) => `${dir}/${String(f).replaceAll('\\', '/')}`))
    .filter((f) => f.endsWith('.jsx') && !/\.test\./.test(f))
  expect(files.length).toBeGreaterThan(400)
  const both = files.filter((f) => { const code = read(f); return hides(code) && takes(code) })
  expect(both.filter((f) => !FINE[f])).toEqual([])
  expect(Object.keys(FINE).filter((f) => !hides(read(f))), 'no longer hidden: take it off the list').toEqual([])
})

it.each(['pages/journal-2-0/components/ColumnsPicker', 'pages/charts/widgets/TickListMenu', 'components/chart/pane/HeaderStatMenu'])('%s', (file) => {
  expect(read(`${file}.jsx`)).toMatch(/opacity: 0 \}/)
  expect(takes(read(`${file}.jsx`))).toBe(true)
})

it('CONTROL: the rule that makes a transition of everything is still there', () => {
  expect(read('styles/tokens.css').replace(/\s+/g, ' ')).toMatch(/prefers-reduced-motion: reduce\) \{ \*, \*::before, \*::after \{[^}]*transition-duration: 0\.01ms !important/)
})
