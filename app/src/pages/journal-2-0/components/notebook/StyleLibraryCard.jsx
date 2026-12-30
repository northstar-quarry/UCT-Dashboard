// P3a Task 9: one community STYLE item in the library (LibraryCard.jsx renders it for every item whose itemType is
// 'style'). Lazy-only: part of the library's chunk, so none of this is in the first open.
//
// The card itself is ItemCard's: Preview and Use, and in its "…":
//   * Customize first: the choices, then a note (the one meaning those words have everywhere).
//   * Add to my templates, with or without "tell me when it changes". The copy is the member's own style row; the
//     server makes it (adoptStyle). A style that holds a widget, routine or tracker opens the adoption sheet instead.
//   * Helpful (a tick), More from its author, Report; an admin also gets Feature/Unfeature and Hide.
// None of them is offered on the member's own item (the server refuses them too).
// ⛔ An author is only ever the opaque `authorHandle` (R-P3-2); nothing here sees an id or an email.
// ⛔ Every failure is a sentence on screen; a server refusal shows the server's fixed sentence, and a
// missing item or an outage a fixed sentence of our own. Nothing fails silently.
import { useId, useRef, useState } from 'react'
import { adoptStyle } from '../../lib/styleLibrary'
import { getGalleryTemplate } from '../../lib/templateGallery'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../lib/notebookTelemetry'
import { ReportSheet } from './TemplateGallery'
import { libraryError } from './styles/styleErrors'
import { useAdminRows } from './GalleryAdminActions'
import { useHelpfulToggle, withStop } from './useHelpfulToggle'
import { doorLostSentence, widgetsWaveOn } from '../../lib/notebookWidgetsFlags'
import { slotFamily } from '../../lib/templateSlots'
import { cardLine } from './library/LibraryCardFacts'
import ItemCard from './library/ItemCard'
import p from './library/parts.module.css'

const listedBlocks = (listing) => {
  const blocks = listing?.payload?.blocks ?? listing?.blocks
  return Array.isArray(blocks) ? blocks : null
}

/** Ruling W11-R25: does a listed style hold a widget, routine or tracker slot? The listing's own blocks decide
 *  (`templateSlots.slotFamily`, the one family test); a listing whose blocks are unknown holds none. */
export function holdsFamilySlot(listing) {
  const blocks = listedBlocks(listing)
  return Boolean(blocks) && blocks.some((b) => slotFamily(b !== null && typeof b === 'object' ? b.block : b) !== null)
}

/** The server's own sentence for a refusal it explains (400 / 402 / 409 / 429); otherwise ours. A 404's
 *  "Not found" and a 5xx say nothing a member can act on. ⛔ ONE rule, `libraryError`'s (final review M-7):
 *  this was a second copy of it without its guard, so a body-less 429 ("request failed (429)", a proxy's own
 *  page) reached a member's card as written. */
export function refusalSentence(err, fallback) {
  return libraryError(err, fallback)
}

// Audit 2026-11-05, S7/S9: ONE WORD, ONE OUTCOME. "Use" makes a note in one press and "Customize first" opens the
// choices and then makes a note, as everywhere else (library/libraryUse.js, the one door). Keeping a copy is its own
// row, "Add to my templates"; it is the card's button only where no note can be made (wave 11 off).
export const ADD_TO_MINE = 'Add to my templates'
export const ADD_AND_NOTIFY = 'Add and get its updates'
export const addedWords = (name) => `Added “${name}” to your templates.`
export const notAddedWords = (title) => `Couldn't add “${title}” to your templates. Nothing was changed.`

export default function StyleLibraryCard({ item, onPreview, onAdopted, onOpenAuthor, onMessage, onChanged, isAdmin = false, busy = false, landNote = null }) {
  const uid = useId()
  const [working, setWorking] = useState(false)
  const workingRef = useRef(false)
  const [reporting, setReporting] = useState(false)
  // Helpful, re-seeded from the server when the item changes (review M-6): one shared copy (P4b review M-1).
  // Wave 11 (Task 11.18): `daysNote` is the 3-day rule's refusal, said under the card's buttons (W11-R8).
  const { helped, voting, toggleHelpful, daysNote } = useHelpfulToggle(item, onMessage)
  const optionsRef = useRef(null)
  const adminRows = useAdminRows({ item, isAdmin, onChanged, onMessage })
  const w11 = widgetsWaveOn(11)

  /** One action of this card at a time; a lost door is a sentence. */
  const once = async (job) => {
    if (workingRef.current || busy) return
    workingRef.current = true
    setWorking(true)
    try {
      await job()
    } catch {
      onMessage?.({ tone: 'error', text: doorLostSentence() })
    } finally {
      workingRef.current = false
      setWorking(false)
    }
  }
  const host = typeof landNote === 'function' ? { landNote } : {}
  const say = (said) => { if (said) onMessage?.({ tone: 'error', text: said }) }
  const useNow = () => once(async () => say(await (await import('./library/libraryUse')).useLibraryTemplate(item, host)))
  const customize = () => once(async () => say(await (await import('./library/libraryUse')).openCustomize(item, host)))

  const add = (notify) => once(async () => {
    // Ruling W11-R25: under wave 11 a style that holds a family slot opens the adoption sheet (its choices and its
    // preview with the member's data). The summary carries no blocks, so the listing is read once.
    if (w11) {
      let listing = listedBlocks(item) ? item : null
      if (!listing) {
        try { listing = await getGalleryTemplate(item.id) } catch { listing = null }
      }
      if (holdsFamilySlot(listing)) {
        const mod = await import('./library/openAdoptSheet')
        mod.openAdoptSheet({ galleryId: item.id, kind: 'template', mode: 'adopt' })
        return
      }
    }
    try {
      const out = await adoptStyle(item.id, { notify })
      // P3a Task 11: counted only once the server made the copy; the choice, never the item.
      trackNotebookEvent(NOTEBOOK_EVENTS.STYLE_ADOPTED, { notify })
      const name = out?.style?.name || item.title
      const credit = typeof out?.credit === 'string' && out.credit.trim() ? ` ${withStop(out.credit.trim())}` : ''
      onMessage?.({ tone: 'ok', text: `${addedWords(name)}${notify ? " You'll hear when its author changes it." : ''}${credit}` })
      onAdopted?.(out?.style)
    } catch (err) {
      onMessage?.({ tone: 'error', text: refusalSentence(err, notAddedWords(item.title)) })
    }
  })

  const menu = [
    ...(item.mine ? [] : [
      w11 && {
        key: 'customize', label: 'Customize first', run: customize, disabled: busy,
        render: (props, content) => <button {...props} data-library-customize="">{content}</button>,
      },
      w11 && { key: 'add', label: ADD_TO_MINE, run: () => add(false), disabled: busy },
      { key: 'add-notify', label: ADD_AND_NOTIFY, run: () => add(true), disabled: busy },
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
    <ItemCard item={item} line={cardLine(item)} busy={busy} using={working} menu={menu} menuRef={optionsRef}
      onPreview={() => onPreview?.(item)}
      onUse={item.mine ? null : w11 ? useNow : () => add(false)} useLabel={w11 ? 'Use' : ADD_TO_MINE}
      data-library-style=""
      status={(
        <>
          {/* The 3-day sentence's live region exists before its text (fix round 1, M-3), so the change is announced. */}
          <p className={daysNote ? p.note : 'sr-only'} id={`${uid}-helpful-days`} role="status" data-helpful-days="">{daysNote}</p>
          {reporting && <ReportSheet item={item} onClose={() => setReporting(false)} returnFocusTo={optionsRef}
            onDone={(text) => onMessage?.({ tone: 'ok', text })} />}
        </>
      )} />
  )
}
