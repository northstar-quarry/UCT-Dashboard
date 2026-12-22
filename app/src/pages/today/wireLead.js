// app/src/pages/today/wireLead.js — the Wire's lead as text, shared by Today's Wire card and the phone app's offline
// snapshot (lib/offlineSnapshot.js), so both say the same sentence.

/** The Wire's lead, as text: the first paragraph of the rundown with real words in it. */
export function wireLead(html) {
  if (!html || typeof DOMParser === 'undefined') return ''
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    for (const p of doc.querySelectorAll('p')) {
      const t = (p.textContent || '').replace(/\s+/g, ' ').trim()
      if (t.length > 40 && !/loading/i.test(t)) return t.length > 260 ? `${t.slice(0, 257).trimEnd()}…` : t
    }
  } catch { /* fall through */ }
  return ''
}
