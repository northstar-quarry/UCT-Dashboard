// Which Quick Answers might already answer what a member is typing (2026-12-26). Pure, and it runs in the browser:
// nothing typed leaves it for this.
//
// The Support page's own search (pages/Support.jsx searchFaqs) wants EVERY word typed to be in an answer, which
// suits a short search and never matches a sentence. Here the words that carry meaning are counted: an answer is
// offered when it holds two of them (or the only one, when the member typed just one), the ones holding most first.

const STOP = new Set((
  'the a an and or but is are was were be been it its this that these those to of in on at for with from by as my me '
  + 'we you your our do does did not no can cant cannot could would should how what why when where which who there '
  + 'here have has had get got just very too so if then than about into out up down any some all please thanks hi '
  + 'hello im ive am will wont dont doesnt isnt still also only now after before again every each'
).split(' '))

const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
/** "charts" and "chart", "loading" and "load" are one word here. */
const stem = (w) => {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3)
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1)
  return w
}
const wordsOf = (s) => norm(s).split(' ').filter((w) => w.length >= 3 && !STOP.has(w)).map(stem)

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
 */
export function suggestFaqs(text, faqs, limit = 3, { prefix = false } = {}) {
  const terms = termsOf(text)
  if (!terms.length || !Array.isArray(faqs)) return []
  const need = Math.min(2, terms.length)
  const scored = []
  faqs.forEach((f, at) => {
    if (!f || !f.id) return
    const inQ = new Set(wordsOf(f.q))
    const all = new Set([...inQ, ...wordsOf(f.keywords)])
    let hits = 0
    let qHits = 0
    for (const t of terms) {
      if (holds(all, t, prefix)) hits += 1
      if (holds(inQ, t, prefix)) qHits += 1
    }
    if (hits >= need) scored.push({ f, hits, qHits, at })
  })
  scored.sort((a, b) => b.hits - a.hits || b.qHits - a.qHits || a.at - b.at)
  return scored.slice(0, Math.max(0, limit)).map((s) => s.f)
}
