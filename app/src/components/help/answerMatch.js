// Which Quick Answers might already answer what a member is typing (2026-12-26). Pure, and it runs in the browser:
// nothing typed leaves it for this.
//
// The Support page's own search (pages/Support.jsx searchFaqs) wants EVERY word typed to be in an answer, which
// suits a short search and never matches a sentence. Here the words that carry meaning are counted: an answer is
// offered when it holds two of them (or the only one, when the member typed just one), the ones holding most first.
//
// A REPORT IS HELD TO MORE THAN A SEARCH (2026-12-28). "This might answer it" sits under a sentence the member is
// writing about something else, and two ordinary words were enough to offer an answer about nothing they said: a
// report about a filter sheet on a phone got a Notebook answer for "screen" and "phone". In a report an ordinary
// word (WEAK) counts half, so an answer needs two words that say something, or one of those and two ordinary ones.
// A search box is unchanged: there the member chose the words.

const STOP = new Set((
  'the a an and or but is are was were be been it its this that these those to of in on at for with from by as my me '
  + 'we you your our do does did not no can cant cannot could would should how what why when where which who there '
  + 'here have has had get got just very too so if then than about into out up down any some all please thanks hi '
  + 'hello im ive am will wont dont doesnt isnt still also only now after before again every each'
).split(' '))

const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
/** "charts" and "chart", "loading" and "load", "settings" and "setting" are one word here: the plural goes first,
 *  then the -ing, so both ends of a word like "settings" come off. */
const stem = (w) => {
  let s = w
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1)
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3)
  return s
}
const rawWordsOf = (s) => norm(s).split(' ').filter((w) => w.length >= 3 && !STOP.has(w))
const wordsOf = (s) => rawWordsOf(s).map(stem)

/** Words that do not say WHICH answer: the device, a piece of any screen, or only that something happened or is
 *  wrong. Kept as they come out of stem(). "load", "blank", "froze" and the names of pages are not here: they are
 *  what a report is about. */
const WEAK = new Set((
  'page phone mobile computer desktop browser app site web screen sheet tab menu button box list side top back '
  + 'click tap open close show look work use add new change set keep move time today first last number word thing '
  + 'nothing wrong broken problem issue help question'
).split(' ').map(stem))

/** How many typed words are looked at: a long report is not searched to its end. */
const TERMS_MAX = 24

/** The words that carry meaning in what was typed, each once, in order. */
export function termsOf(text) {
  return Array.from(new Set(wordsOf(text))).slice(0, TERMS_MAX)
}

const holds = (words, term, prefix) => {
  if (words.has(term)) return true
  if (!prefix) return false
  for (const w of words) if (w.startsWith(term)) return true
  return false
}

/**
 * Up to `limit` of `faqs` ({ id, q, keywords }) for what was typed. An answer needs two of the typed words (one,
 * when only one was typed); those holding more come first, then those holding them in the question itself.
 * The order of `faqs` settles a tie.
 * `prefix`: a typed word also counts when an answer's word begins with it ("watch" finds "watchlist"). For a search
 * box, where the member is still typing the word; not for a report, where every word is whole.
 * `strict` (a report, so on unless `prefix` is): an ordinary word (WEAK) counts half toward the two.
 */
export function suggestFaqs(text, faqs, limit = 3, { prefix = false, strict = !prefix } = {}) {
  const terms = termsOf(text)
  if (!terms.length || !Array.isArray(faqs)) return []
  const need = Math.min(2, terms.length)
  const scored = []
  faqs.forEach((f, at) => {
    if (!f || !f.id) return
    // a word half typed is matched against the answer's words as written too: "loadi" is on its way to "loading",
    // which is kept here as "load"
    const inQ = new Set(prefix ? [...wordsOf(f.q), ...rawWordsOf(f.q)] : wordsOf(f.q))
    const all = new Set(prefix ? [...inQ, ...wordsOf(f.keywords), ...rawWordsOf(f.keywords)] : [...inQ, ...wordsOf(f.keywords)])
    let hits = 0
    let qHits = 0
    let weight = 0
    for (const t of terms) {
      if (holds(all, t, prefix)) { hits += 1; weight += strict && WEAK.has(t) ? 0.5 : 1 }
      if (holds(inQ, t, prefix)) qHits += 1
    }
    if (hits >= need && weight >= need) scored.push({ f, hits, qHits, weight, at })
  })
  scored.sort((a, b) => b.weight - a.weight || b.hits - a.hits || b.qHits - a.qHits || a.at - b.at)
  return scored.slice(0, Math.max(0, limit)).map((s) => s.f)
}
