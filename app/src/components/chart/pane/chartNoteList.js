// app/src/components/chart/pane/chartNoteList.js
//
// ─── THE NOTES UNDER THE CHART, IN THE ORDER A MEMBER NEEDS THEM ──────────────────────────────────────
//
// Pure. The strip (`AttachedPineDisclosures.jsx`) collects the rows; this names, groups and orders them; the plain
// line comes from `plainChartNotes.js`; `ChartNoteStrip.jsx` draws the answer.
//
// ⛔ NEVER DROPPED: every row handed in is in exactly one note handed out, with its full text, word for word.
// ⛔ MERGED ONLY WHEN THE FULL TEXT IS THE SAME: two indicators with one identical note say it once, naming both. Two
// notes that differ by a word are two notes, even where their plain lines read alike.

import { plainNoteOf, TIER } from './plainChartNotes.js'

/** The words of a loss or a difference. A note that says one of these always keeps a line of its own. */
const SAYS_LOSS = /\b(?:not|isn't|aren't|never) (?:drawn|shown|computed|calculated|known|available|served|reproduced)\b|withheld|left (?:blank|out|off)|\bdiffers?\b|\bincomplete\b/i

/** `row.note` without the indicator's name its composer put in front ("My script — ..."), and that name. */
function withoutName(row, names) {
  const at = names.find((n) => row.full.startsWith(`${n} — `))
  return at === undefined ? { text: row.full, name: null } : { text: row.full.slice(at.length + 3), name: at }
}

/**
 * @param {Array<{name: string, note: string, full: string, code?: string, by?: string|string[], retry?: string}>} rows
 *   `note`: as its producer wrote it (a stop's guard still inside); `full`: what a member may read of it
 * @param {string[]} names the names of the indicators drawn on this chart
 * @returns {Array<{key: string, id: string|null, tier: number, by: string[], short: string|null, text: string, fulls: string[], retry: string[]}>}
 *   `short` null: no plain line, so `text` (the present text) is shown
 */
export function chartNotesOf(rows, names = []) {
  const byLength = [...new Set(names)].sort((a, b) => b.length - a.length)   // "RSI 2" before "RSI"
  const groups = new Map()
  for (const row of rows || []) {
    const { text, name } = withoutName(row, byLength)
    const by = [...new Set([...(name ? [name] : []), ...[].concat(row.by || [])])]
    // a stop's row is named after its own indicator, which is not a kind of note
    const same = `${row.code || (row.name === name ? '' : row.name)}\u0000${text}`
    const had = groups.get(same)
    if (had) {
      for (const n of by) if (!had.by.includes(n)) had.by.push(n)
      if (!had.fulls.includes(row.full)) had.fulls.push(row.full)
      if (row.retry && !had.retry.includes(row.retry)) had.retry.push(row.retry)
      continue
    }
    const raw = name && row.note.startsWith(`${name} — `) ? row.note.slice(name.length + 3) : row.note
    const plain = plainNoteOf({ name: row.name, code: row.code || null, text: raw })
    // no entry: treated as a loss, because nothing here can say it is not one
    let tier = plain ? plain.tier : TIER.MISSING
    if (tier === TIER.ABOUT && SAYS_LOSS.test(text)) tier = TIER.INFO
    groups.set(same, { id: plain ? plain.id : null, tier, by, short: plain ? plain.short : null, text, fulls: [row.full],
      retry: row.retry ? [row.retry] : [] })
  }
  const used = new Map()
  return [...groups.values()]
    .map((g, i) => ({ g, i }))
    .sort((a, b) => a.g.tier - b.g.tier || a.i - b.i)
    .map(({ g }) => {
      // stable while a number inside the note moves (a bar count), so an opened note stays open
      const base = `${g.id || g.text}|${g.by.join('|')}`
      const n = used.get(base) || 0
      used.set(base, n + 1)
      return { key: n ? `${base}|${n}` : base, ...g }
    })
}

/** The lines the space is kept for: what is missing and what is limited. Information fills a free line, and never makes one. */
export const lossCountOf = (notes) => notes.filter((n) => n.tier <= TIER.LIMITED).length

/** The notes that take a line of their own. */
export const lineCountOf = (notes) => notes.filter((n) => n.tier !== TIER.ABOUT).length

/** "A", "A and B", "A, B and 2 more". */
export function namesText(by) {
  if (by.length < 3) return by.join(' and ')
  return `${by[0]}, ${by[1]} and ${by.length - 2} more`
}

/** The same notes, by value: what the strip compares before it draws again. */
export function sameNotes(a, b) {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((n, i) => {
    const m = b[i]
    return n.key === m.key && n.tier === m.tier && n.short === m.short && n.text === m.text
      && n.fulls.join('\u0000') === m.fulls.join('\u0000') && n.retry.join() === m.retry.join()
  })
}
