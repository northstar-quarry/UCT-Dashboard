// (2026-12-20, drive DV5502) the notes members read under the chart, as sent, and what they read now
import { describe, it, expect } from 'vitest'
import { memberNote } from './memberNoteText.js'
import fs from 'node:fs'
import path from 'node:path'

const HIGHEST = "TradingView's `ta.highest`, `ta.lowest`, `ta.highestbars` and `ta.lowestbars` read the last `length` values of their source that are not `na`, reaching back past every gap, and fewer while fewer exist (measured from the listing on NYSE:RDDT and AMEX:SPY 1D, captures `vw-cs2-holed-highest-*-2026-11-15` and `vw-cs2-holed-highestbars-rddt-1d-2026-11-15`). This chart's loaded bars start after the symbol's listing, so the window would reach bars this chart does not hold."
const VAR = "A `var` is carried forward from the first bar of the symbol's history on TradingView. On a chart whose bars start at the symbol's listing it draws. What would settle it: nothing to capture — bars reaching the listing."
const EARLY = "On the first bars this chart holds, that bar is one it does not hold: TradingView's history of the symbol begins at its listing and reads a value there (measured: capture `vw-mbb-auto-spy-1d-2026-09-30`, where 225 of 300 reads land before the capture's first bar and none is `na`), where this chart has only `na`."
const GEX = "not drawn: This indicator reads UCT's GEX call wall (`UCT_GEX_CALL_WALL`, `D`): UCT's store holds no `UCT_GEX_CALL_WALL` (`D`) for META, so it is not computed"

describe('a note under the chart says the note, not its evidence', () => {
  it('⭐ a measurement and its captures are dropped; the claim stays whole', () => {
    const out = memberNote(HIGHEST)
    expect(out).not.toMatch(/measured|capture|vw-|2026-/)
    expect(out).toContain('reaching back past every gap, and fewer while fewer exist. This chart')
  })
  it('⭐ the developer\'s "What would settle it" sentence is dropped', () => {
    expect(memberNote(VAR)).toBe("A `var` is carried forward from the first bar of the symbol's history on TradingView. On a chart whose bars start at the symbol's listing it draws.")
  })
  it('a parenthesis with a nested-free measurement mid-sentence', () => {
    expect(memberNote(EARLY)).toBe("On the first bars this chart holds, that bar is one it does not hold: TradingView's history of the symbol begins at its listing and reads a value there, where this chart has only `na`.")
  })
  it('a field named twice reads once', () => {
    expect(memberNote(GEX)).toBe("not drawn: This indicator reads UCT's GEX call wall: UCT's store holds no `UCT_GEX_CALL_WALL` for META, so it is not computed")
  })
  it('⛔ the sentence after the settle sentence stays, and a parenthesis that says "measured" as content stays', () => {
    expect(memberNote("This chart's timeframe is `30`. What would settle it here: the `vw-time-tf` probe measured on this timeframe. Those bars are withheld here."))
      .toBe("This chart's timeframe is `30`. Those bars are withheld here.")
    const content = 'It reaches a step not yet known (line.get_price of a vertical line: what TradingView answers has not been measured yet), so none are drawn.'
    expect(memberNote(content)).toBe(content)
  })
  it('⛔ CONTROL: a plain note, a parenthesis of words, and a non-string pass through unchanged', () => {
    const plain = 'This JavaScript indicator is calculated from Jan 30, 2007: the newest 5,000 bars on this chart (the chart holds more).'
    expect(memberNote(plain)).toBe(plain)
    expect(memberNote(null)).toBe(null)
    expect(memberNote('What would settle it: x')).toBe('What would settle it: x')
  })
})

describe('the chart prints every note through it', () => {
  it('⭐ the disclosure list under the chart wraps each note (after withoutGuardIds)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../pane/AttachedPineDisclosures.jsx'), 'utf8')
    expect(src).toContain('{memberNote(withoutGuardIds(n.note))}')
  })
})
