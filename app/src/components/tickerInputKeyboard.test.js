// Top-tier audit #9: a field that takes a TICKER asks the phone for capitals and turns off autocorrect, so iOS never
// "corrects" NVDA into a word, capitalizes only its first letter, or puts a word suggestion over it. Read from each
// field's own <input> element in source, so a field that loses one of them fails here by name.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = (p) => readFileSync(join(here, '..', p), 'utf8')

/** The attributes of the <input ...> whose text contains `marker`. */
function inputAround(text, marker) {
  const at = text.indexOf(marker)
  if (at < 0) throw new Error(`marker not found: ${marker}`)
  const start = text.lastIndexOf('<input', at)
  const end = text.indexOf('/>', at)
  return text.slice(start, end)
}

const FIELDS = [
  ['pages/charts/mobile/MobileSymbolSheet.jsx', 'aria-label="Search symbol"', 'characters'],
  ['components/chart/SymbolSearch.jsx', 'aria-label="Search symbol or company"', 'characters'],
  ['components/watchlist/TickerCombobox.jsx', 'role="combobox"', 'characters'],
  // the command palette also finds notes by title: the member's own capitals stay, autocorrect still off
  ['components/CommandPalette.jsx', 'aria-activedescendant={activeRowId}', 'none'],
]

describe('ticker fields on a phone keyboard', () => {
  for (const [file, marker, caps] of FIELDS) {
    it(`${file}: autoCapitalize="${caps}", autoCorrect off, spellCheck off`, () => {
      const el = inputAround(src(file), marker)
      expect(el).toContain(`autoCapitalize="${caps}"`)
      expect(el).toContain('autoCorrect="off"')
      expect(el).toContain('spellCheck={false}')
    })
  }
  it('CONTROL: the reader fails a field without them', () => {
    const el = inputAround('<input value={q} aria-label="x" />', 'aria-label="x"')
    expect(el).not.toContain('autoCorrect="off"')
  })
})
