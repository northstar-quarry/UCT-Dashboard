// P4b Task 7: one shared PAGE LAYOUT in the community library (LibraryCard.jsx renders it for every `page_layout`
// item, and only while the list answer says `capabilities.layoutSharing`). Lazy-only, inside the library's chunk.
//
// The card itself is ItemCard's: Preview and Use, and in its "…" Helpful, More from its author and Report (none on the
// member's own item), and an admin's Feature/Unfeature and Hide.
//   * Preview opens LayoutPreviewSheet: the shared lists beside the member's own, by panel label.
//   * Use reads the item in full (its listed `payload` and `version`), then opens AdoptLayoutSheet, the confirm that
//     shows what changes. A layout whose `payload` is null cannot be used: it says the server's sentence and opens
//     nothing (P4b-T6b-R1).
// ⛔ The sheets are the card's; the message they leave (the success line and its Undo) goes to the gallery's own
//    message host, which outlives this card and both sheets (F19).
// ⛔ An author is only ever the opaque `authorHandle` (R-P3-2).
import { useRef, useState } from 'react'
import { LAYOUT_UNSUPPORTED_SENTENCE } from '../../lib/styleLibrary'
import { getGalleryTemplate } from '../../lib/templateGallery'
import { ReportSheet } from './TemplateGallery'
import { refusalSentence } from './StyleLibraryCard'
import { useHelpfulToggle } from './useHelpfulToggle'
import { useAdminRows } from './GalleryAdminActions'
import LayoutPreviewSheet from './LayoutPreviewSheet'
import AdoptLayoutSheet from './AdoptLayoutSheet'
import { cardLine } from './library/LibraryCardFacts'
import ItemCard from './library/ItemCard'

export const PAGE_BADGES = Object.freeze({ today: 'Today', trade: 'Trade page' })

export default function LayoutLibraryCard({ item, onMessage, onOpenAuthor, onChanged, isAdmin = false, busy = false }) {
  const [previewing, setPreviewing] = useState(false)
  const [adopting, setAdopting] = useState(null)          // { version, layout } while the confirm is open
  const [loadingUse, setLoadingUse] = useState(false)
  const [reporting, setReporting] = useState(false)
  const { helped, voting, toggleHelpful } = useHelpfulToggle(item, onMessage)
  const optionsRef = useRef(null)
  const adminRows = useAdminRows({ item, isAdmin, onChanged, onMessage })
  const badge = PAGE_BADGES[item.layoutPage] || null

  // The confirm needs the LISTED payload and version, which only the single read carries.
  const openAdopt = (full) => {
    if (!full || full.payload == null) {
      onMessage?.({ tone: 'error', text: LAYOUT_UNSUPPORTED_SENTENCE })
      return
    }
    setAdopting({ version: full.version, layout: full.payload })
  }
  const use = async () => {
    if (loadingUse) return
    setLoadingUse(true)
    try {
      openAdopt(await getGalleryTemplate(item.id))
    } catch (err) {
      onMessage?.({ tone: 'error', text: refusalSentence(err, "Couldn't load this layout. Nothing was changed.") })
    } finally {
      setLoadingUse(false)
    }
  }

  const menu = [
    ...(item.mine ? [] : [
      { key: 'helpful', label: 'Helpful', toggle: true, checked: helped, run: toggleHelpful, disabled: voting },
      !item.firm && item.authorHandle && onOpenAuthor && {
        key: 'author', label: `More from ${item.author}`, run: () => onOpenAuthor(item.authorHandle, item.id),
        render: (props, content) => <button {...props} data-author-door={item.authorHandle}>{content}</button>,
      },
      { key: 'report', label: 'Report', run: () => setReporting(true) },
    ]),
    ...adminRows,
  ]

  return (
    <ItemCard item={item} busy={busy} using={loadingUse} menu={menu} menuRef={optionsRef}
      line={badge ? <><span data-layout-page={item.layoutPage}>{badge}</span> · {cardLine(item)}</> : cardLine(item)}
      onPreview={() => setPreviewing(true)} onUse={use} data-library-layout=""
      status={(
        <>
          {reporting && <ReportSheet item={item} onClose={() => setReporting(false)} returnFocusTo={optionsRef}
            onDone={(text) => onMessage?.({ tone: 'ok', text })} />}
          {previewing && (
            <LayoutPreviewSheet item={item} onClose={() => setPreviewing(false)}
              onUse={(full) => { setPreviewing(false); openAdopt(full) }} />
          )}
          {adopting && (
            <AdoptLayoutSheet item={item} version={adopting.version} layout={adopting.layout}
              onClose={() => setAdopting(null)} onMessage={onMessage} />
          )}
        </>
      )} />
  )
}
