// The bare "/" menu, written out: every row by its section, in the order a member reads it. Written here by hand, never read from
// components/notebook/SlashMenu.jsx: a row that moves, or a new one nobody placed, reds.
const ORDER = {
  text: ['Heading 1', 'Heading 2', 'Heading 3', 'Quote', 'Callout', 'Toggle', 'Divider', 'Table', '2 columns', '3 columns',
    'Table of contents', 'Code block', 'Emoji', 'Inline math', 'Math block', 'Heading 4', 'Heading 5', 'Heading 6', 'Writing help', 'Template'],
  lists: ['Checklist', 'Bullet list', 'Numbered list', 'Due date', 'Reminder'],
  media: ['Image', 'Attach a file', 'Scan a page', 'Tweet', 'Transcript passage', 'Voice note', 'Dictate'],
  charts: ['Chart', 'MTF stack', 'Before / after', 'Versus'],
  trading: ['Trade plan', 'Trade-plan canvas', 'My price alerts', 'Watchlist snapshot', 'Pre-entry checklist', 'Price stamps', 'Position sizing',
    'Position size calculator', 'My rules', 'Earnings for my names', 'My movers', 'Key levels from my plans', 'Post-trade review',
    'Mood and focus check-in', 'My watchlist today', 'My names reporting', 'Market on my names', 'Room buzz on my names',
    'My earnings reactions', 'My P&L and stats', 'My open positions and risk', 'My rules check', 'My recurring mistakes',
    'My P&L calendar', 'My setup edge'],
  market: ['Price', 'Ticker card', 'Options flow on a ticker', 'Market context', 'Morning wire and exposure', 'UCT Terminal day',
    'News and catalysts', 'Fundamentals', 'Breadth heatmap', 'Index levels', 'Scan results', 'Theme rankings', 'COT positioning', 'Model Book',
    'New highs and lows', 'H/L Pulse', 'Volume surge', 'Options flow tape', 'Market map', 'Stock profile', 'Period sort',
    'Breadth heat ribbon', 'Breadth today', 'Market Tide', 'The week ahead', 'COT heat map', 'Who is crowded', 'Every session since 2008',
    'Most similar to today', 'Indexes', 'Analyst consensus'],
}
export const SECTION_NAMES = ['Text', 'Lists', 'Media', 'Charts', 'My trading', 'From the market', 'My tools']

/** The menu for the rows that are offered, as `section|title`. A row comes as `where it came from|title`: the ready-made widgets
 *  (`widgets|`) close "My trading" and the member's own rows (`tools|`, `mine|`) fill "My tools", both in the order given. */
export function bareMenu(rows) {
  const given = rows.map((r) => { const [from, title] = r.split('|'); return { from, title } })
  const own = given.filter((r) => r.from === 'tools' || r.from === 'mine')
  const ready = given.filter((r) => r.from === 'widgets')
  const rest = given.filter((r) => !own.includes(r) && !ready.includes(r)).map((r) => r.title)
  const known = new Set(Object.values(ORDER).flat())
  const stray = rest.filter((t) => !known.has(t))
  if (stray.length) throw new Error(`no place written down for: ${stray.join(', ')}`)
  return [
    ...Object.entries(ORDER).flatMap(([section, titles]) => [
      ...titles.filter((t) => rest.includes(t)).map((t) => `${section}|${t}`),
      ...(section === 'trading' ? ready.map((r) => `trading|${r.title}`) : []),
    ]),
    ...own.map((r) => `tools|${r.title}`),
  ]
}
/** A menu's rows as `section|title`. */
export const menuAsRows = (items) => items.map((i) => `${i.section}|${i.title}`)
