// ⭐ (2026-12-28) WHY A SERIES HOLDS NO ROWS, IN THE SERVER'S OWN WORDS. The bars route answers an empty UCT data series
// with `history`, a sentence saying why (`api/services/screener_series.py::_history`, `member_series.history_sentence`):
// its archive holds no session of the column for this symbol, the column is still being indexed, the member's own series
// holds no values yet. `secondaryBars._read` keeps it on the entry as `why`; the formula lane's refusal
// (`otherSymbols.js`), a script's strip (`scriptColumns.missingReadSentence`) and the Code tab's look inside a bar
// (`builder/inspect/jsInspection.js`) say it through this one reader. It decides nothing: an entry with rows has no why.

/** The server's own reason `entry` holds no rows, as a clause with no closing stop ('' when it gave none, or the entry
 *  holds rows). */
export function emptyWhyOf(entry) {
  if (!entry || (Array.isArray(entry.bars) && entry.bars.length) || typeof entry.why !== 'string') return ''
  let s = entry.why.trim()
  while (s.endsWith('.')) s = s.slice(0, -1).trimEnd()
  return s
}

// The formula lane's refusal of a read with no rows, when the server said why. ONE maker and ONE reader, so the builder's
// own words for a refusal (`builder/authoring/memberWords.js::chartRefusalWords`) can say the reason and not "prices are
// not available" of a series that was never prices.
const LEFT_BLANK = 'Every value that reads it is left blank'
const NO_DATA_HERE = ', which has no data here. '

/** The sentence a formula's refusal carries for `ticker`, a read with no rows, with the server's reason. */
export function emptyReadSentence(ticker, why) {
  return `This indicator reads \`${ticker}\`${NO_DATA_HERE}${why}. ${LEFT_BLANK}`
}

/** The server's reason inside `emptyReadSentence`'s sentence ('' for any other text). */
export function emptyWhyInSentence(text) {
  const s = String(text == null ? '' : text)
  const from = s.indexOf(NO_DATA_HERE)
  const tail = `. ${LEFT_BLANK}`
  if (from < 0 || !s.endsWith(tail)) return ''
  return s.slice(from + NO_DATA_HERE.length, s.length - tail.length)
}
