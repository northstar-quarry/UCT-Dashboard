// P4b Task 8: "Share this layout", inside the Customize editor's sheet body (PageLayoutEditor opens it; never a
// second sheet). The SERVER builds what leaves from the member's own SAVED layout for this page (R-P4b-3/4): this
// form only names the item and says, before it is sent, what is shared and that an admin reviews it. The form itself is the
// Template library's one share form (notebook/library/ShareForm.jsx).
// ⛔ The body is exactly {page, title, description, category, tradingStyle} (shareLayout): never a list, never an
//    id or an email, and no note is written.
// ⛔ Lazy-only: PageLayoutEditor.jsx (itself behind PageLayoutEditorSlot's lazy import) is the one importer.
import { shareLayout } from '../../lib/styleLibrary'
// refusalSentence (StyleLibraryCard.jsx) is this same function; it is imported from its own module so the editor's
// chunk does not carry the library card.
import { libraryError as refusalSentence } from '../notebook/styles/styleErrors'
import ShareForm from '../notebook/library/ShareForm'

export const SHARE_LAYOUT_NOTE = 'An admin reviews it before it is listed. Only which panels show, and their order, are shared.'
export const LAYOUT_SENT_SENTENCE = 'Sent for review. It is listed once an admin approves it.'
// Sharing a page whose layout is ALREADY listed holds the new version for review; the listed one stays (R-P3-3).
export const LAYOUT_REVISION_SENT_SENTENCE = 'Sent for review. The version listed now stays listed until an admin approves this update.'
export const SHARE_LAYOUT_FAILED = "Couldn't share that layout. Nothing was sent."
const DEFAULT_TITLES = { today: 'My Today layout', trade: 'My trade page layout' }

/** The words after a share: the sent sentence (a first listing, or an update to a listed layout), and how many
 *  panels this build does not know were left out of what was shared (`droppedPanels`, R-P4b-6). */
export function layoutSharedSentence(droppedPanels, { revision = false } = {}) {
  const sent = revision ? LAYOUT_REVISION_SENT_SENTENCE : LAYOUT_SENT_SENTENCE
  const n = Number(droppedPanels) || 0
  if (n <= 0) return sent
  return `${sent} ${n} ${n === 1 ? 'panel' : 'panels'} this version doesn't show ${n === 1 ? 'was' : 'were'} left out.`
}

/**
 * @param page     'today' | 'trade'
 * @param existing the member's shared item for this page (`status.shared[page]`), or null
 * @param onDone   `(sentence) => void` once the server took it
 * @param onCancel Cancel, or the sheet's own close
 * @param onBusy   `(inFlight) => void`: true when it sends, false when it fails (P4b-T8 m3)
 */
export default function ShareLayoutForm({ page, existing, onDone, onCancel, onBusy }) {
  const send = async (values) => {
    const out = await shareLayout({ page, ...values })
    // The server's answer says whether this share was held as an update to a listed layout; only an answer with no
    // summary falls back to what the status said before it was sent.
    const revision = out?.template ? out.template.hasRevision === true : existing?.status === 'approved'
    onDone?.(layoutSharedSentence(out?.droppedPanels, { revision }))
  }
  return (
    <ShareForm label="Share this layout" name={DEFAULT_TITLES[page] || DEFAULT_TITLES.trade} note={SHARE_LAYOUT_NOTE}
      send={send} explain={(err) => refusalSentence(err, SHARE_LAYOUT_FAILED)} onBusy={onBusy} onCancel={onCancel} />
  )
}
