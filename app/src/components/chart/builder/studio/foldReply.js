// app/src/components/chart/builder/studio/foldReply.js
//
// ⭐⭐ (2026-12-12) A LONG REPLY SAYS ONE THING FIRST. Round 300, set A: 16 of the 18 first replies marked "long and dense" run past 700
// characters, and not one of the 20 marked well worded does. So a reply of up to `WHOLE` characters is shown as it came, and a longer
// one shows what was drawn and what the member must know (what was assumed, what it cannot do, what UCT's check found, the question);
// the rest stands under "More about this". ⛔ Nothing is cut: shown and folded together are the whole reply, in its own order.

/** A reply of up to this many characters is shown whole. */
export const WHOLE = 600
/** What stays in view of a longer one. */
const SHOWN = 520
/** A limit, and what a mark means, may take it this far: past 700 characters a reply was marked dense. */
const WITH_MEANING = 700
/** ⭐⭐ (2026-12-16) What the member ASKED FOR may take the view this far. Capability and dev sets on 820478: in 9 of 60 replies a
 *  part the member named (the BOS lines, the equity pane, the cover rule, the cross markers, the table) was described only under
 *  "More about this", because the sentences before it had used the 700. A named part is the first thing its asker looks for. */
const ASKED_ROOM = 900
/** Folding away less than this is not worth a press. */
const WORTH = 120

/** UCT's own lines, and the question: always in view.
 *  (2026-12-17) ...and its line about the results table: a member who asked for the numbers reads them there
 *  (`dockText.withTableRead`), and on the dev set that line sat behind the fold (K005, K006). */
const ALWAYS = /\?\s*$|^(?:On the (?:last|newest)|UCT['’]s (?:check|data)|Check a few|I couldn['’]t test|Estimates, not read|Not (?:included|drawn|built)|A choice for you|Checked on|On the chart: the table (?:gives|reads))/
/** What the member must know: what was chosen for them, what stands in for what, and where it does not work. */
const MUST_KNOW = /\bI (?:read|used|assumed|chose|took|set|counted|kept|left|can['’]t|could)\b|\byou (?:didn['’]t|did not|gave)\b|\b(?:does not|doesn['’]t) (?:show|hold|include|work)\b|\bmay (?:not match|differ)\b|\bstands? in for\b|\bestimated?\b|\bworks? (?:only )?on\b|\bonly (?:on|the newest|works|while|when)\b|\bnot (?:a live|drawn|available|the)\b|\bin the settings\b|\bcan change until\b/i

/** Where the drawing stops, is late, is blank or stands on something else: the limits whose absence cost round 300 its points. ⛔ "The
 *  newest bar can change until it closes" is true of every indicator and is no such limit. */
const LIMIT = /\b(?:(?:the|its|only the) (?:newest|last|latest) \d+ (?!(?:\w+ )?(?:bars?|sessions?|days?)\b)|(?:works?|runs|meant|draws?) (?:only )?(?:on|for) [^.]{0,30}charts?\b|(?:stays?|is|are|shows?) (?:blank|empty|nothing)|no (?:earnings|windows|history|data)\b|(?:confirmed|labelled|drawn|marked)[^.]{0,30} \d+ bars (?:late|later|after)|only \d+ bars after|not a live signal|starts? (?:only )?(?:in|once)\b|only [^.]{0,20}loaded|can change after|stands? in for|(?:an?|is) (?:estimate|approximation)|estimated|doesn['’]t count|not counted)/i

/** A list of chosen numbers: it names "the newest 50 kept" among them, and is no limit. */
const SETTINGS = /\bI (?:also )?(?:assumed|chose|used)\b|\bin the settings\b|\bmy assumptions?\b/i

/** A mark, line or colour, and what it stands for. */
const DRAWN_SAYS = /^(?:An?|The|Each|Every|Green|Red|Blue|Orange|Grey|Gray|Yellow|Purple|White|It|Above|Below)\b[^.]*\b(?:marks?|means?|shows?|shows that|is the|are the|tells?|turns?|colou?red|shaded|shades?|fires?)\b/i
/** ⭐⭐ (2026-12-14, set d bundle 2: ~10 PASSING ideas lost points because the visible reply never said a part was built: exit markers,
 *  a ratio pane, background shading, an alert, a trend line) a sentence that names a THING ON THE CHART and DRAWING it is what was
 *  drawn, however it opens: "It also draws exit markers ...", "A second pane plots the ratio", "An alert fires when ...". */
const DRAWN_THING = /\b(?:lines?|markers?|arrows?|triangles?|diamonds?|dots?|circles?|labels?|tags?|boxes|box|zones?|bands?|clouds?|channels?|tables?|panes?|backgrounds?|shading|histograms?|columns?|bars?|candles?|levels?|alerts?|signals?|ribbons?|fills?)\b/i
const DRAWN_VERB = /\b(?:draws?|drawn|plots?|plotted|marks?|marked|shades?|shaded|paints?|painted|colou?rs?|colou?red|highlights?|labels?|labelled|lists?|fires?|appears?|sits?|adds?|shows?|puts?|places?)\b/i
const DRAWN = { test: (s) => DRAWN_SAYS.test(s) || (DRAWN_THING.test(s) && DRAWN_VERB.test(s)) }

/** Words of an ask that name nothing a sentence could be about. */
const ASK_NOISE = new Set(('the and for with from that this when then than each every into onto over under above below also only just '
  + 'want need please make build create show draw plot add give put use using indicator chart script code can you could would like '
  + 'its has have are was were will not but all any one two per out off how what which where who them they their there here').split(' '))
const stem = (w) => (w.length < 4 ? w : /(?:s|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w)
/** The things an ask names: its words of three letters or more (and its short capitals: HH, LL, RS), without the plural. */
export function askedWords(ask) {
  const out = new Set()
  for (const w of String(ask || '').match(/[A-Za-z][A-Za-z0-9]+/g) || []) {
    const low = w.toLowerCase()
    if (ASK_NOISE.has(low) || (w.length < 3 && w !== w.toUpperCase())) continue
    out.add(stem(low))
  }
  return out
}
const wordsIn = (s) => new Set((s.match(/[A-Za-z][A-Za-z0-9]+/g) || []).map((w) => stem(w.toLowerCase())))

/** A sentence that only makes sense after the one before it: "Those settings ...", "It stops on that bar." */
const LEANS_BACK = /^\s*(?:Those|These|That|This|They|Their|Both)\b|\b(?:that|those|these) (?:bars?|lines?|levels?|settings?|days?|zones?|prices?|swings?|points?|values?|sessions?)\b/

/** A line of a bulleted or numbered list. */
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/
const sentencesOf = (text) => (text.match(/[\s\S]*?[.!?]+["”’)]*(?=\s|$)\s*|[\s\S]+$/g) || [text]).filter((s) => s.trim())

/** ⭐⭐ (2026-12-13, canary2 strategy-010: the fold kept two bullets of five in view and put three under "More") the reply's
 *  sentences, with each bulleted list, and the sentence that introduces it (ending in a colon), ONE part: a list is shown
 *  whole or folded whole, never cut. */
export function partsOf(whole) {
  const out = []
  let text = ''
  let list = ''
  for (const line of whole.match(/[^\n]*\n|[^\n]+$/g) || []) {
    if (BULLET.test(line)) {
      if (!list) {
        const before = sentencesOf(text)
        const intro = before.length && /:\s*$/.test(before[before.length - 1]) ? before.pop() : ''
        out.push(...before)
        text = ''
        list = intro
      }
      list += line
    } else if (list && !line.trim()) {
      list += line
    } else {
      if (list) { out.push(list); list = '' }
      text += line
    }
  }
  if (list) out.push(list)
  if (text.trim()) out.push(...sentencesOf(text))
  return out.filter((s) => s.trim())
}

/** @param {string} reply
 *  @param {number} [above]  characters of the same reply already shown above it (the card's one-line meaning)
 *  @param {string} [ask]    the member's own words: a part they named is shown before a detail they did not ask about
 *  @returns {{text: string, more: string}} the reply as it stands open, and what is folded ("" when nothing is) */
export function foldReply(reply, above = 0, ask = '') {
  const whole = String(reply || '').trim()
  if (whole.length + above <= WHOLE) return { text: whole, more: '' }
  // (a full stop inside a number is followed by no space, so "0.3" never ends a sentence)
  const parts = partsOf(whole)
  if (parts.length < 4) return { text: whole, more: '' }
  const keep = new Set([0])
  let size = parts[0].length + above
  const take = (i) => { if (!keep.has(i)) { keep.add(i); size += parts[i].length } }
  parts.forEach((s, i) => { if (ALWAYS.test(s.trim())) take(i) })
  const fixed = new Set(keep)
  // ⭐⭐ (2026-12-16) WHAT WAS ASKED FOR COMES FIRST: while a named thing is in no shown sentence, the sentence that names the most of
  // them is shown (the first, between equals), up to `ASKED_ROOM`
  const open = askedWords(ask)
  const said = parts.map(wordsIn)
  const cover = (i) => said[i].forEach((w) => open.delete(w))
  keep.forEach(cover)
  for (;;) {
    let best = -1
    let gain = 0
    parts.forEach((s, i) => {
      if (keep.has(i) || size + s.length > ASKED_ROOM) return
      let n = 0
      said[i].forEach((w) => { if (open.has(w)) n += 1 })
      if (n > gain) { gain = n; best = i }
    })
    if (best < 0) break
    take(best)
    cover(best)
  }
  // what is drawn comes before what was assumed: a mark nobody explains is worse than a setting named one press later
  for (const [fits, room] of [[(s) => LIMIT.test(s) && !SETTINGS.test(s), WITH_MEANING], [(s) => DRAWN.test(s), WITH_MEANING], [(s) => MUST_KNOW.test(s), SHOWN], [() => true, SHOWN]]) {
    parts.forEach((s, i) => { if (!keep.has(i) && fits(s) && size + s.length <= room) take(i) })
  }
  // ⭐⭐ (2026-12-16, capability K010 "It stops on that bar." / K028 "Those settings ..." shown alone) A SENTENCE THAT LEANS ON THE ONE
  // BEFORE IT IS NEVER SHOWN WITHOUT IT: the one before is shown too where there is room, else both stand under the fold
  for (let i = parts.length - 1; i > 0; i -= 1) {
    if (!keep.has(i) || keep.has(i - 1) || !LEANS_BACK.test(parts[i])) continue
    if (size + parts[i - 1].length <= ASKED_ROOM) take(i - 1)
    else if (!fixed.has(i)) { keep.delete(i); size -= parts[i].length }
  }
  const side = (on) => parts.filter((_, i) => keep.has(i) === on).join('').trim().replace(/[ \t]{2,}/g, ' ')
  const more = side(false)
  return more.length < WORTH ? { text: whole, more: '' } : { text: side(true), more }
}
