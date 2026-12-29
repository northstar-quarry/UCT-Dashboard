// P3a Task 10: "Share to community" for one of the member's own styles (StylesManager opens it).
// The SERVER builds what leaves (template_gallery.style_payload: a built-in kind only, the outline inlined,
// known blocks, built-in property defaults); this form only names the item and says, before Submit, what
// will happen. A submission waits for an admin before anyone else can see it.
// ⛔ Lazy-only: StylesManager's own chunk imports this, nothing eager does (R-P3-5).
// ⛔ An author is only the opaque handle the server assigns; nothing here sends an id or an email beyond the
//    member's own style id (shareStyle's body is exactly {styleId, title, description, category, tradingStyle}).
// ⛔ P3a-T4-m6: a style whose outline points at a template the member deleted is shared WITHOUT an outline.
//    The server does that silently, so this form says it first (OUTLINE_GONE_SENTENCE).
// P3b Task 5: for a style already in the library, the form also carries "Add an example note" (AddExampleNoteDoor,
//    loaded on demand), read from the author's own "Shared by you" list and its `capabilities.exampleNotes`.
// Notebook widgets wave 11 (Task 11.15): a style holding a widget, routine or tracker slot is a TEMPLATE, and while
//    wave 11 is on it opens the share preview (library/SharePreviewSheet, loaded on demand) instead of this form, so
//    the author sees exactly what of each held widget, routine and tracker travels. Wave 11 off, it is this form.
import { Suspense, useEffect, useState } from 'react'
import { linkedStyleItem, shareStyle, useLibraryList } from '../../../lib/styleLibrary'
import { getJournalStyle } from '../../../lib/journalStyles'
import { useMemberTemplates } from '../../../lib/memberTemplates'
import { libraryError } from './styleErrors'
import lazyChunk from '../../../lib/lazyChunk'
import { widgetsWaveOn } from '../../../lib/notebookWidgetsFlags'
import { slotFamily } from '../../../lib/templateSlots'
import ShareForm from '../library/ShareForm'
import Window from '../library/Window'
import p from '../library/parts.module.css'

export const SHARE_NOTE = 'An admin reviews it before it is listed. Your own property defaults are not shared.'
export const SENT_SENTENCE = 'Sent for review. It is listed once an admin approves it.'
// M-7: sharing an ALREADY-LISTED style again holds the new version for review; the listed one stays (R-P3-3).
export const REVISION_SENT_SENTENCE = 'Sent for review. The version listed now stays listed until an admin approves this update.'
export const OUTLINE_GONE_SENTENCE = 'This template’s outline came from one you deleted, so it will be shared without an outline.'
const FAILED_SENTENCE = "Couldn't share that template. Nothing was sent."
export const EXAMPLE_DOOR_HINT = 'Show other members this template in use with one of your notes. You see exactly what they will see before anything is sent.'
// P3b: loaded on demand, so the door's chunk is named only inside this lazy chunk (AddExampleNoteDoor.jsx says why).
const AddExampleNoteDoor = lazyChunk(() => import('./AddExampleNoteDoor'))
const SharePreviewSheet = lazyChunk(() => import('../library/SharePreviewSheet'))

/** The words after a share: the sent sentence (a first listing, or an update to a listed style), and how many
 *  of the member's own defaults stayed home. */
export function sharedSentence(droppedProperties, { revision = false } = {}) {
  const sent = revision ? REVISION_SENT_SENTENCE : SENT_SENTENCE
  const n = Number(droppedProperties) || 0
  if (n <= 0) return sent
  return `${sent} ${n} of your own property defaults ${n === 1 ? 'was' : 'were'} left out.`
}

/** True when the outline the server would share comes from a template that no longer exists. Unknown (the
 *  style or the templates could not be read) is never "gone": the line is a warning, not a guess. */
function outlineGone(full, templates) {
  if (!full || !templates) return false
  if (full.outlineBodyJson?.content?.length) return false          // the server shares the style's own outline first
  return Boolean(full.outlineTemplateId) && !templates.some((t) => t.id === full.outlineTemplateId)
}

/** True when a style holds a widget, routine or tracker slot (ruling W11-R2), i.e. it is a template. */
export function holdsFamilySlot(style) {
  return Array.isArray(style?.blocks) && style.blocks.some((b) => slotFamily(b?.block) !== null)
}

/**
 * @param style    the member's style row (from the journal styles list)
 * @param onShared `(sentence) => void` after the server took it: the words to show (sharedSentence)
 * @param onClose  Cancel, Escape, or the Sheet's own close
 */
export default function ShareStyleForm({ style, onShared, onClose }) {
  if (widgetsWaveOn(11) && holdsFamilySlot(style)) {
    return (
      <Suspense fallback={null}>
        <SharePreviewSheet kind="template" id={style.id} onClose={onClose} onDone={onShared} />
      </Suspense>
    )
  }
  return <PlainShareStyleForm style={style} onShared={onShared} onClose={onClose} />
}

function PlainShareStyleForm({ style, onShared, onClose }) {
  const [full, setFull] = useState(null)               // the style with its outline, for the deleted-template check
  const { templates, isLoading: templatesLoading, error: templatesError } = useMemberTemplates({ enabled: Boolean(style?.outlineTemplateId) })

  useEffect(() => {
    if (!style?.outlineTemplateId) return undefined
    let live = true
    getJournalStyle(style.id).then(
      (out) => { if (live) setFull(out?.style || null) },
      () => { if (live) setFull(null) },          // unknown: no warning (the share itself still answers for itself)
    )
    return () => { live = false }
  }, [style?.id, style?.outlineTemplateId])

  const gone = outlineGone(full, templatesLoading || templatesError ? null : templates)
  // P3b Task 5: a style ALREADY in the library (the author's own item, pending or approved, not hidden) can have
  // an example note added from here, while the server's list says `capabilities.exampleNotes` (ruling P3b-R7). A
  // style shared just now has it the next time this form opens; the post-share flow is P3a's, unchanged.
  const mine = useLibraryList({ section: 'mine' })
  const linked = mine.exampleNotes ? linkedStyleItem(mine.templates, style?.id) : null

  const send = async (values) => {
    const out = await shareStyle({ styleId: style.id, ...values })
    onShared?.(sharedSentence(out?.droppedProperties, { revision: out?.template?.hasRevision === true }))
  }

  const name = style?.name || ''
  return (
    <Window open onClose={onClose} title={name ? `Share “${name}”` : 'Share this template'} maxWidth={480}>
      <div className={p.stack}>
        <ShareForm label={`Share ${name || 'this template'} to the Template library`} name={name} note={SHARE_NOTE} warning={gone ? OUTLINE_GONE_SENTENCE : null}
          send={send} explain={(err) => libraryError(err, FAILED_SENTENCE)} />
        {linked && (
          <section className={p.stack} data-example-door="">
            <p className={p.note}>{EXAMPLE_DOOR_HINT}</p>
            <Suspense fallback={null}><AddExampleNoteDoor styleItemId={linked.id} /></Suspense>
          </section>
        )}
      </div>
    </Window>
  )
}
