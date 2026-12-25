// app/src/components/chart/builder/studio/dockText.js
//
// ⭐⭐ (2026-12-12) WHAT THE MEMBER READS OF AN ANSWER, IN ONE PLACE. The graders of the Create Indicator canary scored the
// reply the door SENT while the dock showed another text: a formula's reply cut at 400 characters, a refusal rewritten, our
// check's line inside the "Not included" list. `dockText` is the text of one transcript entry exactly as the dock draws it:
// `IndicatorStudio` renders from it, `dockText.test.js` compares it with what the door sent for every kind of turn, and the
// eval's digest reads it. ⛔ No React, no state: a pure function of the entry.
import { NOT_RUN_HEADLINE } from '../runsHere'
import { foldReply } from './foldReply'
import { consolidatedNotes, friendlyRefusal, plainLines, plainText, splitDoesNot } from './plainWords'
import { changedLine } from './changedWords'

/** Did UCT's own check run this on bars? The answer's facts say so (`verified`); the sentence is for an answer kept from before. */
const uctRanIt = (t) => !!(t.verified && Number(t.verified.bars) > 0) || /\bChecked on \d+ /.test(t.said || '')

/** The door's answer when a build did not fit the turn (`NO_ROOM_FOR_SCRIPT_REPLY`): a failed build like any other. */
const NOTHING_BUILT = /nothing changed\. Ask again\b/i

/** What the assistant said it built, split: the first sentence is the card's one-line meaning, the rest stays in the
 *  conversation (said once, never twice). */
export function saidParts(said) {
  const { lead, doesNot } = splitDoesNot(said)
  const first = (lead.match(/^.*?[.!?](?=\s|$)/) || lead.match(/^.*/) || [lead])[0]
  const meaning = first.replace(/^(?:I\s+)?Built (?:it|this)?\s*(?:on the price chart|in its own pane)?\s*:\s*/i, '').replace(/^./, (c) => c.toUpperCase())
  return { meaning, rest: lead.slice(first.length).trim(), doesNot }
}
/** The door's one short line about a choice, "" when it sent none (or sent something else than a line of text). */
export function choiceHint(t, choice) {
  const card = (t && Array.isArray(t.cards) ? t.cards : []).find((c) => c && c.label === choice)
  return card && typeof card.preview === 'string' ? plainText(card.preview).slice(0, 120) : ''
}

/** ⭐ (2026-12-12, coordinator's ruling) THE DOOR'S NOTES A MEMBER NEEDS: what was NOT TESTED, and what was ASSUMED for them (UCT's
 *  reading of their words, a default it picked). The first kind first, at most two, plain. Every other note ("Built to UCT's
 *  checked formula ...", a kept name, how a running value is recomputed) stays on the entry and in the log. */
export const DOOR_NOTES_MAX = 2
const NOTE_KINDS = [/^Not tested here\b/, /\bis read as UCT's definition\b/, /^Using\b.*\bUCT's standard\b/]
export function doorNotes(t, reply = '') {
  const all = (t && t.notes && Array.isArray(t.notes.uct)) ? t.notes.uct.filter((x) => typeof x === 'string') : []
  const told = reply.toLowerCase()
  return NOTE_KINDS.flatMap((re) => all.filter((x) => re.test(x)))
    .map((x) => plainText(x.replace(/\s*\([^()]*\)/g, '').replace(/\s*;[^.]*(?=\.|$)/, '')))
    .filter((x, i, a) => x && a.indexOf(x) === i && !told.includes(x.toLowerCase()))
    .slice(0, DOOR_NOTES_MAX)
}

/**
 * @param {object} t  a transcript entry of the assistant's side
 * @param {{current?: boolean, words?: string}} ctx  `current`: the build the card under it shows; `words`: the member's ask
 * @returns {{meaning: string, text: string[], more: string, notIncluded: string[], notes: string[], steps: object[], choices: string[], tone: string|null}}
 *   in the order the dock draws them: `text`, `more` (the rest of a long reply, folded under it: `foldReply.js`), `notIncluded`, `notes`, `steps` (buttons), and `meaning` on the card below;
 *   `choices` are a question's answers, which the dock draws as buttons over the box
 */
/** ⭐⭐ (2026-12-17) UCT's own line about a results table, with the numbers the chart's table reads (`engine/tableReads.js`).
 *  The door names the rows ("the table gives Trades, Win rate and Profit factor, counted over all the history the chart has
 *  loaded"): it cannot know their values on the member's chart. Where the chart has drawn the table and every named row
 *  is in it, the line says them. ⛔ Every row or none: a list with one number missing reads as a table with a blank. */
// ⛔ (2026-12-20) the door's old wording ("all the history the chart has loaded") was untrue past 5,000 bars; saved
// conversations still carry it, so both are read and the true one is said
const TABLE_GIVES = /On the chart: the table gives (.+?), counted over (?:all the history the chart has loaded|every bar the indicator is calculated on)\./
export function withTableRead(text, rows) {
  if (typeof text !== 'string' || !Array.isArray(rows) || rows.length < 2) return text
  return text.replace(TABLE_GIVES, (whole, listed) => {
    const value = new Map(rows.map(([a, b]) => [String(a).toLowerCase(), String(b)]))
    const head = listed.split(', ')
    const tail = head.pop()
    // the last two names are joined by "and", and a name may hold an "and" of its own
    let names = null
    for (let at = tail.indexOf(' and '); at >= 0 && !names; at = tail.indexOf(' and ', at + 1)) {
      const pair = [tail.slice(0, at), tail.slice(at + 5)]
      if (pair.every((n) => value.has(n.toLowerCase()))) names = [...head, ...pair]
    }
    if (!names && value.has(tail.toLowerCase())) names = [...head, tail]
    if (!names || !names.every((n) => value.has(n.toLowerCase()) && value.get(n.toLowerCase()))) return whole
    const reads = names.map((n) => `${n} ${value.get(n.toLowerCase())}`)
    const said = reads.length > 1 ? `${reads.slice(0, -1).join(', ')} and ${reads[reads.length - 1]}` : reads[0]
    return `On the chart: the table reads ${said}, counted over every bar the indicator is calculated on.`
  })
}

/** ⭐⭐ (2026-12-17) UCT's COUNT LINE IS NOT SHOWN ("On the last 1499 daily bars, ending 3 Dec, `Entry` fired 27 times, most
 *  recently 31 Aug; ..."). With the winning fold in place it was the dev graders' commonest remaining note on a reply
 *  (15 of 28): code-style names, a window that ends before the member's chart does, a count that sits beside a results
 *  table counting something else, after the closing question. The chart shows the marks themselves.
 *  ⛔ KEPT where it tells the member something the chart does not show at first sight: that a signal has NOT fired, or
 *  that they must scroll back to see it; and its other sentences (the table line, a blank cell) are not touched. */
const COUNT_LINE = /On the last \d[\d,]* [a-z0-9-]+(?: [a-z0-9-]+)? bars,/g
/** ⭐⭐ (2026-12-19, dev ask M008: "The newest New 6-month low is on 8 Apr 2025" reads awkwardly) a label that opens with
 *  New / Last / First is said as "the latest <label> signal" (`door_self_verify.LABEL_OPENS_NEWEST` says the same). */
const LABEL_OPENS_NEWEST = /^\s*(?:new|newest|latest|last|first)\b/i
const newestOf = (label, first) => (label && LABEL_OPENS_NEWEST.test(label) ? `${first ? 'The' : 'the'} latest ${label} signal` : `${first ? 'The' : 'the'} newest ${label || 'signal'}`)
/** ⭐⭐ (2026-12-24, shortfall rank MARK_OUT_OF_VIEW) one kind of mark in view and another far back: the door names the far
 *  one in a clause of its own (`api/services/door_far_marks.py`, its FURTHER words). That clause is what the member is
 *  shown; the counts beside it (kinds the chart shows at first sight) go, as before. */
const FAR_CLAUSE = /; (the (?:newest|latest) `.+? further back than the chart first shows: scroll back on the chart to see (?:it|them))\.$/
const farSaid = (sentence) => {
  const m = sentence.match(FAR_CLAUSE)
  return m ? `${m[1].charAt(0).toUpperCase()}${m[1].slice(1).replace(/`([^`]+)`/g, '$1')}.` : ''
}
export function withoutCountLine(text) {
  if (typeof text !== 'string' || !text.includes('On the last ')) return text
  let out = text
  for (let m = COUNT_LINE.exec(text); m; m = COUNT_LINE.exec(text)) {
    const rest = text.slice(m.index)
    const end = rest.search(/\.(?=\s|$)/)
    const sentence = end < 0 ? rest : rest.slice(0, end + 1)
    if (!/\bfired (?:once|\d[\d,]* times)\b/.test(sentence) || /has not fired|the table reads/.test(sentence)) continue
    // where every one of them is further back than the chart first shows, the member is told WHERE the newest is, in a
    // trader's words: no window, no count, no code-style name
    const far = farSaid(sentence)
    const back = !far && /scroll back/.test(sentence) ? [...sentence.matchAll(/(?:`([^`]+)`|\bit) fired (?:once, on|\d[\d,]* times, most recently) ([^;.]+)/g)] : []
    const said = far || back.length ? far || `${back.map((x, i) => `${newestOf(x[1], !i)} is on ${x[2].trim()}`).join('; ')}: scroll back on the chart to see ${back.length > 1 ? 'them' : 'it'}.` : ''
    out = out.replace(sentence, said)
  }
  return out === text ? text : out.replace(/[ \t]{2,}/g, ' ').replace(/ +\n/g, '\n').trim()
}

/** ⭐⭐ (2026-12-22, shortfall themes: capability-N435, capability-N116, capability-N630, long_conversation-D004: the leads
 *  of UCT's own sentences were read as internal wording in the member's reply) UCT'S OWN LINES OPEN IN THE MEMBER'S
 *  WORDS. The door marks its own sentences with a lead, and that lead is how the door, the
 *  fold and every saved conversation know them, so it is kept on the wire and said plainly here, where the member reads:
 *  "UCT's check on 260 AAPL daily bars: x" is "Tested on 260 AAPL daily bars: x"; "UCT's check: x" and "A choice for
 *  you: x" are the sentence itself. Every fact of the sentence stays. */
const CHECK_ON = /UCT['’]s check on ([^:\n]{1,80}?): /g
const BARE_LEAD = /(^|[.!?)"”]\s+|\n\s*)(?:UCT['’]s check|A choice for you): +(\S)/g
export function ownLinesInMemberWords(text) {
  if (typeof text !== 'string' || !text) return text
  return text.replace(CHECK_ON, 'Tested on $1: ').replace(BARE_LEAD, (whole, before, first) => before + first.toUpperCase())
}
/** A line of the reply as the dock shows it: the table's own numbers in, and UCT's own lines in the member's words. */
const shownLine = (text, tableRows) => ownLinesInMemberWords(withTableRead(text, tableRows))

function replyText(t, { current = false, words = '', tableRows = null } = {}) {
  // ...and a name in code-style backticks is a name: the dock sets no code, so the marks themselves were shown
  if (t && typeof t.said === 'string') t = { ...t, said: withoutCountLine(t.said).replace(/`([^`\n]{1,60})`/g, '$1') }
  const out = { meaning: '', text: [], more: '', notIncluded: [], notes: [], steps: [], choices: [], tone: null }
  if (!t) return out
  if (t.kind === 'refusal' || t.kind === 'unsupported' || t.kind === 'stopped') {
    const r = friendlyRefusal({ gate: t.gate, reason: t.reason || '', lines: t.lines, words, kind: t.kind, stoppedLeftS: t.stoppedLeftS })
    return { ...out, tone: r.tone, text: [r.text], steps: r.steps,
      notes: t.kind === 'unsupported' ? consolidatedNotes(t.lines && t.lines[0], (t.lines || []).slice(1), { gate: t.gate }) : [] }
  }
  if (t.kind === 'question') return { ...out, text: plainLines([t.reply || '', ...((t.questions || []).map((q) => q.text))]),
    choices: (t.questions || []).flatMap((q) => q.choices || []).map((c) => [c, choiceHint(t, c)].filter(Boolean).join(': ')) }
  if (t.kind === 'script' || t.kind === 'script-js') {
    const { lead, doesNot } = splitDoesNot(t.said || '')
    const runs = !!((t.kind === 'script' ? t.script : t.jsScript) || {}).runs
    // "not run on a chart yet" is untrue of a script UCT's own check ran
    const head = (t.lines || [])[0] || ''
    const line = head === NOT_RUN_HEADLINE && uctRanIt(t) ? '' : plainText(head)
    const f = foldReply(lead, 0, words)
    return { ...out, text: f.text ? [shownLine(f.text, tableRows)] : [], more: shownLine(f.more, tableRows), notIncluded: doesNot, notes: t.kind === 'script' || !runs ? [line].filter(Boolean) : [] }
  }
  if (t.kind === 'answer') {
    const { lead, doesNot } = splitDoesNot((t.lines || []).join(' '))
    return { ...out, text: lead ? [lead] : [], notIncluded: doesNot, steps: t.offer ? [{ label: plainText(t.offer.label) }] : (words && NOTHING_BUILT.test(lead) ? [{ label: 'Try again', message: words }] : []) }
  }
  if (t.kind === 'created' || t.kind === 'patched') {
    const said = typeof t.said === 'string' ? t.said : ''
    const { lead, doesNot } = splitDoesNot(said)
    const { meaning, rest } = saidParts(said)
    const f = current ? foldReply(rest, meaning.length, words) : foldReply(lead, 0, words)
    const shown = shownLine(f.text, tableRows)
    const own = ownLinesInMemberWords(lead) || plainText((t.lines || [])[0] || 'Updated your indicator.')
    return { ...out, meaning: current ? meaning : '', text: shown ? [shown] : (!current || !said) ? [own] : [], more: shownLine(f.more, tableRows), notIncluded: current ? doesNot : [], notes: doorNotes(t, said) }
  }
  // undo, offer settled, saved, flip, opened: the pipeline's own short lines
  return { ...out, text: plainLines(t.lines).slice(0, 3) }
}

/** The text of one entry (see the note above `replyText`), with `changed`: what a follow-up changed, read off the indicator
 *  itself (`whatChanged.js`, said by `changedWords.js`), drawn under the reply. '' for every entry that carries none. */
export function dockText(t, ctx) {
  const d = replyText(t, ctx)
  const kind = t && t.kind
  const shows = kind === 'patched' || kind === 'script-js'
  return { ...d, changed: shows ? changedLine(t.changed) : '' }
}

/** The same as one block of text, for a reader that has no dock: the card's meaning first, as the eye meets it. */
export function dockPlain(t, ctx) {
  const d = dockText(t, ctx)
  return [d.meaning, ...d.text, d.more ? `[Folded. The member sees this only after pressing "More about this": ${d.more}]` : '', d.changed, d.notIncluded.length ? `Not included: ${d.notIncluded.join('; ')}.` : '', ...d.notes,
    d.steps.length || d.choices.length ? `[Buttons: ${[...d.steps.map((s) => s.label), ...d.choices].join(' | ')}]` : ''].filter(Boolean).join('\n')
}
