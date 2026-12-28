// What a template holds, shown before it is used: composed by the server from the member's own data (their latest
// ticker). `useStylePreview()` reads it, StylePreview draws it: the New note window (KindSection) and the template
// manager show the same thing.
import { useState } from 'react'
import { previewJournalStyle } from '../../../lib/journalStyles'
import { BLOCK_KINDS, blockLabel, tfWord } from '../../../lib/journalBlocks'
import { familyLabel, slotFamily, slotLabel, slotNamesOf } from '../../../lib/templateSlots'
import { WIDGET_REGISTRY } from '../../../../../widgets/registry'
import TemplatePreview from '../TemplatePreview'
import { reportError } from './styleErrors'

// How a style's preview names a block. TemplatePreview (in the Notebook's first-open closure) draws no widget
// and knows no block catalog, so each widgetEmbed is swapped, here, for a one-line italic paragraph:
// the chart with its ticker, a style block by its catalog name, any other widget this app KNOWS by its own
// name, and only a block this bundle does not know at all as one from a newer version.
const KNOWN_BLOCKS = new Set(BLOCK_KINDS.map((b) => b.id))
// Wave 11 (Task 11.14): a template slot names its target. A filled built slot is a `builtWidget` embed (its
// `title`), a routine or tracker slot a trader block (its `name` when the preview carries one); an unfilled slot keeps
// its family id. Each reads `Widget: Equity curve`, or the family word alone when no name came with it.
// Ruling W11-R21: an unfilled slot takes the display name the served style or the preview answer carries for it
// (`names`, keyed by block id as Task 11.5 serves `slotNames`, read by `slotNamesOf`), through `slotLabel`. A placed
// node names itself (`title` / `name`); it is never looked up by a ref key the server does not send (fix round 1, m-3).
const NODE_FAMILY = Object.freeze({ builtWidget: 'built', routine: 'routine', tracker: 'tracker' })
const ownName = (v) => (typeof v === 'string' && v.trim() ? v : null)
export function blockLine(node, names = {}) {
  const id = node.attrs?.widgetId
  const params = node.attrs?.params || {}
  if (id === 'chart' && params.symbol) return `Chart · ${params.symbol} · ${tfWord(params.tf)}`
  if (KNOWN_BLOCKS.has(id)) return blockLabel(id)
  if (slotFamily(id)) {
    const own = ownName(params.title) ?? ownName(params.name)
    return own ? familyLabel(slotFamily(id), own) : slotLabel({ block: id, settings: params }, names)
  }
  if (Object.hasOwn(NODE_FAMILY, id)) return familyLabel(NODE_FAMILY[id], ownName(params.title) ?? ownName(params.name))
  return WIDGET_REGISTRY[id]?.labels?.header || blockLabel(id)
}
const labelled = (n, names = {}) => {
  if (n?.type === 'widgetEmbed') return { type: 'paragraph', content: [{ type: 'text', text: blockLine(n, names), marks: [{ type: 'italic' }] }] }
  return Array.isArray(n?.content) ? { ...n, content: n.content.map((c) => labelled(c, names)) } : n
}

/** `{ current, show(style), close() }`; `current` is `{ style, loading, body, ticker, error }` or null. */
export function useStylePreview() {
  const [current, setCurrent] = useState(null)
  const show = async (style) => {
    setCurrent({ style, loading: true })
    let next
    try {
      const out = await previewJournalStyle({ styleId: style.id })
      // The names the style itself carries, then the preview answer's (the newer reading wins).
      next = { body: labelled(out.bodyJson, { ...slotNamesOf(style), ...slotNamesOf(out) }), ticker: out.ticker }
    } catch (e) {
      next = { error: reportError(e, "Couldn't build the preview.") }      // never a bare "500" (M-2)
    }
    setCurrent((now) => (now?.style === style ? { style, loading: false, ...next } : now))
  }
  return { current, show, close: () => setCurrent(null) }
}

/** Whether a template holds the chart of the note's ticker: the one block that needs a ticker to show. */
export const holdsTickerChart = (blocks) => (blocks || []).some((b) => b?.block === 'chart')

/** `onUse(style)`: what the window's button does; without it there is no button. */
export default function StylePreview({ preview, onUse = null, busy = false }) {
  const p = preview.current
  if (!p) return null
  const waits = !p.loading && !p.error && !p.ticker && holdsTickerChart(p.style.blocks)
  return (
    <TemplatePreview open onClose={preview.close} title={p.style.name}
      subtitle={p.ticker ? `Shown with ${p.ticker}, from your notes.` : waits ? 'Add a ticker to see the chart block.' : ''}
      emptyText={waits ? null : undefined}
      body={p.body} loading={p.loading} loadError={p.error} busy={busy} useLabel="Use" showUse={Boolean(onUse)}
      onUse={() => { preview.close(); onUse?.(p.style) }} />
  )
}
