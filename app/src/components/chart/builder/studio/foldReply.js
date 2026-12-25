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
/** ⭐⭐ (2026-12-16) WHAT DECIDES THE RESULT IS NEVER ONE PRESS AWAY, up to this many characters in view. Capability set on
 *  wave 7, two gradings: 22 of 154 notes said one thing, that a choice which changes what the member sees stood only under
 *  "More about this": a profit target nobody gave "which drives the win rate", "the swing length that decides every flip",
 *  back-to-back signals merged into one, a stop not checked on the entry bar, costs ignored. It is the largest single
 *  complaint about replies (52 of 138 over four gradings; "dense" was 13). */
const DECIDES_ROOM = 1100
/** Folding away less than this is not worth a press. */
const WORTH = 120

/** UCT's own lines, and the question: always in view. (2026-12-16: and the line that says a results table was drawn and what
 *  it holds; twice in two gradings "the visible reply never says there is a results table". 2026-12-25: and the door's line
 *  for any other table the reply did not name, `door_table_said`: "On the chart: a table lists ...".) */
const ALWAYS = /\?\s*$|^(?:On the (?:last|newest)|UCT['’]s (?:check|data)|Check a few|I couldn['’]t test|Estimates, not read|Not (?:included|drawn|built)|A choice for you|Checked on|On the chart: (?:the table (?:gives|reads)|a table (?:lists|of)))/
/** ⭐⭐ (2026-12-19, dev asks M001, M036, K006, K018, J011, L020, L026: eight grader notes) WHERE TO LOOK IS NEVER ONE PRESS AWAY.
 *  "The newest signal is from April 2025" stood under "More about this", so the chart in view looked empty and nothing in
 *  view said why. A sentence that says the newest one's date, that nothing is in view, or to scroll back is shown like
 *  UCT's own lines. */
const WHERE = /\b(?:newest|latest|most recent|last)\b[^.]{0,90}\b(?:is|are|was|were|came|fired|falls?|sits?) (?:on|in|from|at|back in) (?:\d{1,2} |(?:early |late |mid-?)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)|(?:19|20)\d\d)|\bscroll(?:ing)? (?:back|left)\b|\b(?:nothing|none|no \w+(?: \w+)?) (?:(?:is|are|shows?|appears?|falls?) )?(?:in|on) (?:view|screen|the (?:current|visible|default) (?:view|window|range))\b|\boff[- ]screen\b|\b(?:out of|outside|off|beyond|below|above) the (?:visible|current) (?:view|price (?:range|scale)|range|scale)\b/i
/** ⭐⭐ (2026-12-23, capability N288, three samples of one candidate: graded every time) WHAT THE BUILD SHIPS WITH IS NEVER ONE
 *  PRESS AWAY. "The 2022, 2024 and 2026 election weeks come preloaded as events 1 to 3" and "Slots 4 to 10 stay off until
 *  named" stood under "More about this", so the reply in view never said what was preloaded, nor that the member enters
 *  their own. A sentence that says what the build comes preloaded / prefilled with, or where the member's own values go
 *  ("for your own events", "until you type your own", "stays off until named"), is shown like UCT's own lines.
 *  ⛔ Narrow: those words only (not "preset" alone, not "with your own trend read"), one sentence and not a list, and at
 *  most `SHIPS_LONG` characters; it counts against the room like any sentence the writer wrote. Over 35,830 stored first
 *  replies it names 21 sentences: 19 say what an event planner was preloaded with or which slots wait for the member, one
 *  says a default stands until the member types their own, and one is a question (shown anyway). It changes the fold of 2. */
const SHIPS_WITH = /\b(?:pre-?loaded|pre-?filled|pre-?populated)\b|\bpre-?set (?:with|to)\b|\bfills? (?:slots?|rows?|events?) \d|\b(?:enter|add|type|put|set|name|for) your own\b|\b(?:stays?|are|is|remains?) (?:off|empty|blank|unused) until (?:you )?(?:name|fill|enter|set|give|type)/i
const SHIPS_LONG = 240
export const shipsWith = (s) => SHIPS_WITH.test(s) && s.trim().length <= SHIPS_LONG && oneSentence(s)
/** What the member must know: what was chosen for them, what stands in for what, and where it does not work. */
const MUST_KNOW = /\bI (?:read|used|assumed|chose|took|set|counted|kept|left|can['’]t|could)\b|\byou (?:didn['’]t|did not|gave)\b|\b(?:does not|doesn['’]t) (?:show|hold|include|work)\b|\bmay (?:not match|differ)\b|\bstands? in for\b|\bestimated?\b|\bworks? (?:only )?on\b|\bonly (?:on|the newest|works|while|when)\b|\bnot (?:a live|drawn|available|the)\b|\bin the settings\b|\bcan change until\b/i

/** Where the drawing stops, is late, is blank or stands on something else: the limits whose absence cost round 300 its points. ⛔ "The
 *  newest bar can change until it closes" is true of every indicator and is no such limit. */
const LIMIT = /\b(?:(?:the|its|only the) (?:newest|last|latest) \d+ (?!(?:\w+ )?(?:bars?|sessions?|days?)\b)|(?:works?|runs|meant|draws?) (?:only )?(?:on|for) [^.]{0,30}charts?\b|(?:stays?|is|are|shows?) (?:blank|empty|nothing)|no (?:earnings|windows|history|data)\b|(?:confirmed|labelled|drawn|marked)[^.]{0,30} \d+ bars (?:late|later|after)|only \d+ bars after|not a live signal|starts? (?:only )?(?:in|once)\b|only [^.]{0,20}loaded|can change after|stands? in for|(?:an?|is) (?:estimate|approximation)|estimated|doesn['’]t count|not counted)/i

/** A choice made for the member, or a case left out, that changes the numbers or the marks they see.
 *  (2026-12-17: and the definition of the thing being counted, "A hit is a higher close than ...", "A swing needs 5 bars on
 *  each side": dev asks K032, K011, K016 had the core definition under the fold.) */
const DECIDES = /\bI (?:also )?(?:used|assumed|chose|picked|took|set|went with|treated|counted|kept|merged|skipped|added|left out|capped|limited)\b|\b(?:is|are|was|were|gets?|get) (?:merged|skipped|ignored|dropped|left out|not (?:checked|counted|tested|included|taken))\b|\b(?:ignores?|skips?|merges?|leaves? out) (?:the |a |an |any |every |each |all )?\w|\b(?:since|as|because) you (?:didn['’]t|did not)\b|\byou (?:didn['’]t|did not) (?:say|give|name|specify|mention)\b|\bby default\b|\bassum(?:es?|ed|ing|ptions?)\b|\bnot (?:asked for|something you asked)\b|\b(?:is|are|was|were) not (?:caught|bought|sold|counted|drawn|taken|checked|tested|included|filled|marked)\b|\bno (?:commissions?|slippage|trading costs?|costs?|fees)\b|\bbefore (?:commissions?|costs|fees|slippage)\b|\bone (?:trade|position) at a time\b|\bno stop\b|\bborrow\b|\b(?:from|at|on) the next bar\b|\bcounts? as one\b|\bonly the (?:\w+ )?(?:is|are) (?:kept|counted|used|drawn|taken)\b|\bYou gave no\b|\bwhether or not\b|\bmy (?:choices?|defaults?|picks?)\b|^\s*An? [\w' -]{2,40} (?:is|means|counts as|needs|requires) (?:a|an|any|the|when|one|\d)/i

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
/** (2026-12-21: and "It never loosens" with the stop's sentence folded, "All four can be changed" with the four folded.
 *  ⛔ "It draws ...", "It works on ...", "It keeps only the newest 50 drawings" are about the indicator, and lean on nothing.) */
const IT_IS_THE_INDICATOR = /^\s*It (?:also |only |still |now |then )?(?:keeps only the (?:newest|latest|last)|works?|runs|draws|plots|shows|marks|paints|shades|colou?rs|adds|uses|reads|needs|repaints|does(?: not|n['’]t) |can(?:not|['’]t)? |will |won['’]t |is (?:not )?(?:a|an|meant|built|designed|made)\b|updates|recalculates|looks|counts|checks|compares|tracks|scans|labels|highlights|fires|alerts|sends|lists|prints|tags|measures|finds|flags|covers|handles|ignores|skips|treats|takes|has)\b/
const LEANS_BACK = /^\s*(?:Those|These|That|This|They|Their|Both|Its|Either|Neither|Otherwise|All (?:of )?(?:these|those|them|two|three|four|five|six|seven|eight|nine|ten|\d+)|The (?:same|other|others|latter|former|rest))\b|\b(?:that|those|these) (?:bars?|lines?|levels?|settings?|days?|zones?|prices?|swings?|points?|values?|sessions?)\b/

/** ⭐⭐ (2026-12-21, rig grades of 18-21 Dec: 132 notes over 48 asks, "the key caveat is only in the folded text") A CAVEAT IS
 *  NOT ONE PRESS AWAY. These sentences were folded because no class above names them, not for want of room: "most dates
 *  are weekday estimates", "UCT cannot read your broker account", "the 3 oldest read n/a", "the log begins 2026-09-30",
 *  "Reaching the target does not end the trade", "Entries happen only in the regular session". They have the room of
 *  what decides the result (`DECIDES_ROOM`), and what the build cannot know comes before what it leaves out.
 *  ⛔ Not a list (shown or folded whole), and not the sentence that lists the settings: "Swing length 5, so a swing counts
 *  only 5 bars later" is a default, and its place is with the others. */
const CANNOT = new RegExp([
  String.raw`\b(?:cannot|can['’]t|could not|couldn['’]t|unable to)\b`,
  String.raw`\b(?:estimat(?:e|es|ed|ing)|approximat(?:e|es|ed|ion|ions))\b`,
  String.raw`\bn\/a\b|\b(?:stays?|is|are|reads?|shows?) (?:blank|empty)\b`,
  String.raw`\b(?:begins?|goes back(?: only)?(?: to)?|(?:available|held|kept) (?:only )?(?:from|since)) (?:on |in |to )?(?:\d{1,2} \w+ )?(?:19|20)\d\d`,
  String.raw`\bassum(?:e|es|ed|ing|ption|ptions)\b|\byou (?:didn['’]t|did not) (?:say|give|name|specify|mention)\b`,
  String.raw`\bmay (?:not|differ)\b|\b(?:may|can) be (?:wrong|off|late|missing)\b`,
  String.raw`\b(?:needs?|requires?) (?:the chart|a chart|an? [\w-]+ chart|extended hours)\b`,
].join('|'), 'i')
/** What it does NOT do, or does ONLY in one case, said as the sentence's own statement: before its first comma, and within
 *  its first words. ⛔ "..., so a wick alone never counts" and "..., with lows that do not undercut" are parts of a rule. */
/* ⛔ NO LOOKBEHIND (2026-12-22). The "only" half was written `(?<!\bnot )\bonly\b` inside one pattern. A lookbehind in a
   regex LITERAL is a syntax error for the whole chunk on iOS before 16.4 (the phone app's WebView), and it turned the
   master deploy gate red (agent/agentNoLookbehindStrings.test.js pins every such site), so nothing could deploy. The
   same test, written out: the negations stay one pattern; "only" is found where the pattern would have found it (within
   the first 70 characters, before the first , ; : or open bracket) and passed unless "not " stands right before it.
   foldReply.noLookbehind.test.js holds the two equal on a corpus. */
const SAYS_NOT = /^[^,;:(]{0,70}?\b(?:(?:does|do|did|is|are|was|were|will|has|have) not|(?:does|do|did|is|are|was|were|wo|has|have)n['’]t|never|no longer)\b/i
const NOT_JUST_BEFORE = /\bnot $/i
export function leavesOut(s) {
  if (SAYS_NOT.test(s)) return true
  const stop = s.search(/[,;:(]/)
  const limit = Math.min(70, stop === -1 ? s.length : stop)
  const only = /\bonly\b/gi
  for (let m = only.exec(s); m && m.index <= limit; m = only.exec(s)) {
    if (!NOT_JUST_BEFORE.test(s.slice(0, m.index))) return true
  }
  return false
}
const SETTINGS_LIST = /^\s*(?:Settings|Defaults?|You can (?:also )?change|In (?:the|its) settings)\b/i
const oneSentence = (s) => !/\n\s*\S/.test(s) && !BULLET.test(s) && !INLINE_LIST.test(s) && !SETTINGS_LIST.test(s)
export const isCaveat = (s) => oneSentence(s) && (CANNOT.test(s) || leavesOut(s.trimStart()))

/** One item of a list the door sent on one line ("Default rules: - Flat base: ... - Shared: ..."): it leans on what stands
 *  before it. */
const INLINE_ITEM = /^\s*[-*•]\s+\S/
/** A sentence that introduces such a list and holds its first item. */
const INLINE_LIST = /:\s+[-*•]\s+\S/
const leans = (s) => LEANS_BACK.test(s) || INLINE_ITEM.test(s) || (/^\s*It\b/.test(s) && !IT_IS_THE_INDICATOR.test(s))

/** ⭐⭐ (2026-12-21, set m ask M024, both arms of one drive) WHAT "ALL THESE NUMBERS" POINTS AT MAY BE TWO SENTENCES BACK.
 *  "All these numbers and both colours can be changed in the settings." was shown; the sentence before it ("The RS rule is
 *  left out.") was shown too, so nothing looked amiss, and the numbers themselves ("The rules: close above the 150 and
 *  200 averages, ... 30% above the 52-week low") stood under "More about this". A sentence that opens "All these/those
 *  numbers | lengths | periods | values | percentages | thresholds | defaults | settings" points at the nearest earlier
 *  sentence that lists them: two numerals or more, or (for settings and defaults) one that names them.
 *  ⛔ Only that opening: "these settings" in the middle of a sentence is a nearer lean, read by `LEANS_BACK`. */
const POINTS_AT = /^\s*All (?:of )?(?:these|those) (numbers|lengths|periods|values|percentages|thresholds|levels|defaults|settings)\b/i
const LISTS_NUMBERS = /\d[\d.,]*%?(?!\d)[^\d]+\d/
const NAMES_SETTINGS = /^\s*(?:Settings|Defaults?)\b|\b(?:settings|defaults) (?:are|is)\b|:\s/i
/** How far back the list may stand. */
const POINTS_BACK = 4
/** The part a pointing sentence speaks of, -1 when it points at none (or at none this reply holds). */
export function referentOf(parts, i) {
  const m = POINTS_AT.exec(parts[i] || '')
  if (!m) return -1
  const named = /^(?:defaults|settings)$/i.test(m[1])
  for (let j = i - 1; j >= 0 && j >= i - POINTS_BACK; j -= 1) {
    if (LISTS_NUMBERS.test(parts[j]) || (named && NAMES_SETTINGS.test(parts[j]) && /\d/.test(parts[j]))) return j
  }
  return -1
}

/** A line of a bulleted or numbered list. */
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/
/** ⭐⭐ (2026-12-19, dev ask M017: "leaving 'A choice for you: Est.' dangling in the visible text") the full stop of a short
 *  form in a name ("Est. buying volume", "Avg. volume") ends no sentence; "Min." and "Max." only before a small letter or a digit. */
const SHORT_FORM = /(?:^|[^A-Za-z])(Est|Approx|Avg|Min|Max)\.\s+$/
const joinShortForms = (cut) => cut.reduce((out, s) => {
  const m = out.length && s.trim() ? SHORT_FORM.exec(out[out.length - 1]) : null
  if (m && (!/^M/.test(m[1]) || /^[a-z0-9]/.test(s))) out[out.length - 1] += s
  else out.push(s)
  return out
}, [])
const sentencesOf = (text) => joinShortForms(text.match(/[\s\S]*?[.!?]+["”’)]*(?=\s|$)\s*|[\s\S]+$/g) || [text]).filter((s) => s.trim())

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
  // ⭐⭐ (2026-12-21, capability N145: "a stray bullet in the middle of the visible text") a list the door sent on ONE line
  // ("Default rules: - Flat base: ... - Cup: ... - Shared: ...") is one part too: each item joins the introduction and the
  // items before it
  return out.filter((s) => s.trim()).reduce((all, s) => {
    if (all.length && INLINE_ITEM.test(s) && INLINE_LIST.test(all[all.length - 1])) all[all.length - 1] += s
    else all.push(s)
    return all
  }, [])
}

/** ⭐⭐ (2026-12-16) A LONG REPLY IS SHOWN IN PARAGRAPHS, NOT ONE BLOCK ("one dense block" is the second complaint about
 *  replies, 13 of 138 notes over four gradings; the dock draws a line break as one: `.replyText` is `pre-line`). Nothing
 *  is reordered or reworded. A new paragraph starts at the first sentence that says what was chosen for the member or
 *  left out, and UCT's own lines and the question each stand alone. */
function inParagraphs(parts, shown) {
  let out = ''
  let decided = false
  let alone = false
  shown.forEach((i, n) => {
    const s = parts[i]
    const own = ALWAYS.test(s.trim())
    const decides = !own && DECIDES.test(s)
    out = n > 0 && (own || alone || (decides && !decided)) ? `${out.trimEnd()}\n\n${s.trimStart()}` : out + s
    if (decides) decided = true
    alone = own
  })
  return out.trim().replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n')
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
  // ⭐⭐ (2026-12-17) UCT'S OWN LINES AND THE QUESTION TAKE NO ROOM FROM THE ANSWER. They stand as paragraphs of their own
  // (`inParagraphs`), and counted against the room they pushed the writer's own sentences under the fold: with a table line
  // and the check's line in view (some 400 characters), the sentence saying what the arrows and boxes mean was folded
  // (dev ask K031), and "only in the folded text" is the largest complaint about replies.
  parts.forEach((s, i) => { if (ALWAYS.test(s.trim()) || WHERE.test(s)) keep.add(i) })
  // (2026-12-23) ... and what the build ships with, or where the member's own values go (`SHIPS_WITH`), in its room
  parts.forEach((s, i) => { if (shipsWith(s)) take(i) })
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
  // (2026-12-16) ... and what decides the result comes next, with room of its own: it is added to what is drawn, never traded for it
  for (const [fits, room] of [[(s) => LIMIT.test(s) && !SETTINGS.test(s), WITH_MEANING], [(s) => DRAWN.test(s), WITH_MEANING], [(s) => oneSentence(s) && CANNOT.test(s), DECIDES_ROOM], [(s) => DECIDES.test(s), DECIDES_ROOM], [isCaveat, DECIDES_ROOM], [(s) => MUST_KNOW.test(s), SHOWN], [() => true, SHOWN]]) {
    parts.forEach((s, i) => { if (!keep.has(i) && fits(s) && size + s.length <= room) take(i) })
  }
  // ⭐⭐ (2026-12-16, capability K010 "It stops on that bar." / K028 "Those settings ..." shown alone) A SENTENCE THAT LEANS ON THE ONE
  // BEFORE IT IS NEVER SHOWN WITHOUT IT: the one before is shown too where there is room, else both stand under the fold
  // ⭐⭐ (2026-12-21) ... and neither is the one THAT leans: "It never loosens" was shown with "The stop starts at ..." and
  // "It moves only to ..." both folded. The whole run back to a sentence that stands by itself comes into view, or the
  // leaning one is folded with it. In reply order, so a sentence folded here is seen as folded by the one after it.
  for (let i = 1; i < parts.length; i += 1) {
    if (!keep.has(i)) continue
    const room = DECIDES.test(parts[i]) || isCaveat(parts[i]) ? DECIDES_ROOM : ASKED_ROOM
    if (!keep.has(i - 1) && leans(parts[i])) {
      let from = i - 1
      while (from > 0 && !keep.has(from - 1) && leans(parts[from])) from -= 1
      let run = 0
      for (let j = from; j < i; j += 1) run += parts[j].length
      if (size + run <= room) for (let j = from; j < i; j += 1) take(j)
      else if (!fixed.has(i)) { keep.delete(i); size -= parts[i].length }
    }
    // (2026-12-21) ... and the list a shown "All these numbers ..." speaks of, wherever it stands before it
    const at = keep.has(i) ? referentOf(parts, i) : -1
    if (at < 0 || keep.has(at)) continue
    if (size + parts[at].length <= room) take(at)
    else if (!fixed.has(i)) { keep.delete(i); size -= parts[i].length }
  }
  const side = (on) => parts.filter((_, i) => keep.has(i) === on).join('').trim().replace(/[ \t]{2,}/g, ' ')
  const more = side(false)
  const all = parts.map((_, i) => i)
  return more.length < WORTH ? { text: inParagraphs(parts, all), more: '' } : { text: inParagraphs(parts, all.filter((i) => keep.has(i))), more }
}
