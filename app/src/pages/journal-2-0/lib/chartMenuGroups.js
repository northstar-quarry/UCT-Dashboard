// The right-click menu of a chart outside the Charts board (on a phone: the sheet behind the chart's "…"), kept short.
// StockChart sends every row it has for the spot that was pressed: eight timeframes, six chart types and the chart's own
// switches stood under each other, forty rows in all. Here each of those lists is one row that opens.
// Every row keeps its id and its handler; only where it stands changes.

const SWITCHES = new Set(['pr-log', 'pr-magnet', 'pr-eh', 'pr-swing', 'pr-vol', 'pr-arrow-color'])
const isList = (section) => section.id === 'tf' || section.id === 'ctype'

// One of the list is on: a radio, and its name stands on the row that opens the list.
function asRow(section) {
  const submenu = section.items.map((item) => ({ ...item, kind: 'choice' }))
  return { id: section.id, label: section.title, kind: 'submenu', value: submenu.find((item) => item.checked)?.label, submenu }
}

export function chartGroups(sections) {
  const lists = sections.filter(isList).map(asRow)
  if (!lists.length) return sections
  const rest = sections.filter((section) => !isList(section))
  const at = rest.findIndex((section) => section.id === 'region')
  const region = rest[at] || { id: 'region', title: 'Chart', items: [] }
  const switches = region.items.filter((item) => SWITCHES.has(item.id))
  const items = [...lists, ...region.items.filter((item) => !SWITCHES.has(item.id))]
  if (switches.length) items.push({ id: 'switches', label: 'Chart options', kind: 'submenu', submenu: switches })
  const group = { ...region, items }
  return at < 0 ? [...rest, group] : rest.map((section, i) => (i === at ? group : section))
}
