// app/src/lib/inlineMarkdown.jsx — one-line markdown for short server text (alert rows, card excerpts).
//
// ⭐ Why: alert titles/messages and the Compass profile excerpt are written by the server as markdown, and the bell and
// the Compass overview printed them raw — members read `**Anthropic ($ANT)** is gapping **+11.89%**` and
// `# Trader Profile … **Log one setup` (mobile UX audit problem 6). These surfaces show ONE line of text, so this is not
// a document renderer: block markers (`#`, `>`, `- `) are dropped, and `**bold**`, `__bold__`, `*em*` and
// `` `code` `` become inline elements. It never uses innerHTML, so no markup the server sends can reach the DOM.

const BLOCK_PREFIX = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?=\S)|\d+[.)]\s+)/

/** The text without block markers or inline emphasis marks: for a notification body, an aria-label, a title. */
export function stripMarkdown(text) {
  if (text == null) return ''
  return String(text)
    .split('\n')
    .map((line) => line.replace(BLOCK_PREFIX, ''))
    .join(' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^_\w])_([^_\s][^_]*?)_(?![_\w])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// ⛔ No lookbehind: the declared floor is iOS 16 and lookbehind is a SyntaxError before Safari 16.4 (the whole chunk
// would fail to parse). `**` is tried before `*` at each position, so a single-star match never eats a bold pair.
const TOKEN = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*?\*)/g

/** React nodes for one line of markdown. Plain text in, plain text out (no wrapper) when there is nothing to format. */
export function renderInlineMarkdown(text) {
  if (text == null || text === '') return text
  const flat = String(text).split('\n').map((line) => line.replace(BLOCK_PREFIX, '')).join(' ').replace(/\s{2,}/g, ' ').trim()
  const parts = flat.split(TOKEN)
  if (parts.length === 1) return flat
  return parts.map((p, i) => {
    if (!p) return null
    if ((p.startsWith('**') && p.endsWith('**')) || (p.startsWith('__') && p.endsWith('__'))) {
      return <strong key={i}>{p.slice(2, -2)}</strong>
    }
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2) return <code key={i}>{p.slice(1, -1)}</code>
    if (p.length > 2 && p.startsWith('*') && p.endsWith('*')) {
      return <em key={i}>{p.slice(1, -1)}</em>
    }
    return p
  })
}
