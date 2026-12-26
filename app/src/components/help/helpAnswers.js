// The Support page's Quick Answers, for the Help chunks (2026-12-26): the report panel offers them as a member types
// and the Help menu searches them. ONE list: the page's own (pages/Support.jsx FAQS, with its own rule for which are
// shown), fetched as code on first use, so neither the panel's chunk nor the menu's carries it.

let loading = null
let topicOf = null      // the page's own rule for which topic a path belongs to (pages/Support.jsx inferSourceTopic)

/** What loadAnswers() resolves when the code could not load: nothing is offered, and the next call asks again.
 *  Named, so a failed load is never read as "there are no answers" (lib/swallowedFetch.census.test.js). */
export const ANSWERS_UNAVAILABLE = null

async function readAnswers() {
  try {
    const m = await import('../../pages/Support')
    if (typeof m.visibleFaqs !== 'function') return ANSWERS_UNAVAILABLE
    topicOf = typeof m.inferSourceTopic === 'function' ? m.inferSourceTopic : null
    return m.visibleFaqs()
  } catch {
    return ANSWERS_UNAVAILABLE
  }
}

/** The answers a member may be shown right now ([{ id, topic, q, keywords, a }]), or null when the code could not
 *  load (offline, or a build that has since been replaced): then nothing is offered, and the next call tries again. */
export function loadAnswers() {
  if (!loading) {
    loading = readAnswers().then((list) => {
      if (!list) loading = null
      return list
    })
  }
  return loading
}

/** The answers about the page the member is on (up to `limit`), by the Support page's own rule; [] when the page
 *  has no topic of its own, or before the answers have loaded. */
export function answersForPath(list, pathname, limit = 4) {
  if (!Array.isArray(list) || typeof topicOf !== 'function') return []
  let topic = null
  try { topic = topicOf({ state: { from: String(pathname || '') } }) } catch { topic = null }
  return topic ? list.filter((f) => f.topic === topic).slice(0, limit) : []
}

/** "That answered it": counted as a helpful vote for that answer, like the thumb on the Support page. Best effort:
 *  a vote that does not arrive changes nothing the member sees. */
export function voteHelpful(faqId) {
  try {
    fetch(`/api/auth/faq-vote/${encodeURIComponent(faqId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ helpful: true }),
    }).catch(() => {})
  } catch { /* no fetch here: nothing to count */ }
}
