// The notes list's AI window, under the list's bar: ask the whole Notebook, or say what to change in it (AiActionsPanel, while
// `notebook_ai_actions_enabled` is on). It is the note's AI window (NoteAiPanel.jsx) for the whole Notebook: the same head, one
// part at a time, and a part keeps what it holds while the other one is open and while the window is closed (the list keeps this
// mounted from its first opening on). On touch it is a sheet from below. A cited source opens in place, through the one shared
// router (lib/openCitation.js): a document page in the document viewer, a captured web passage in its sheet, a note as the note.
//
// A lazy chunk of its own (tabs/NotebookTab.jsx, through NotebookAiPanelSlot.jsx): the Notebook's first open does not carry it.
// Its × (or Escape) hands focus back to the button that opened it through `onClose`.
import { useEffect, useRef, useState } from 'react'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import { RELOAD_TO_RECOVER, heldModule, pageReload, useHeldModule } from '../../lib/heldModule'
import whenIdle from '../../lib/whenIdle'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import { openSpanningCitation } from '../../lib/openCitation'
import { PlainButton } from '../formParts'
import AiHead from './AiHead'
import AskPanel, { PanelShell } from './AskPanel'
import { closeOnEscape } from './askPanelAnchor'
import DocumentPreviewSheet from './DocumentPreviewSheet'
import CapturedSourceSheet from './CapturedSourceSheet'
import HelpAnswerLink from './HelpAnswerLink'
import styles from './NotebookAiPanel.module.css'

// Fetched only while its switch is on, and held (lib/heldModule.js), not `lazyChunk` + Suspense, whose reveal is held back about
// 300 ms even with the chunk in hand: once when the page is idle, and again each time its tab is opened without it.
export const aiActionsLoaders = { box: () => import('./AiActionsPanel') }
export const aiActionsModule = heldModule(() => aiActionsLoaders.box())
const actionsOn = () => notebookFlag('notebook_ai_actions_enabled') === true
if (typeof window !== 'undefined') whenIdle(() => { if (actionsOn()) aiActionsModule.warm() })
export const AI_ACTIONS_UNAVAILABLE = 'This could not be loaded.'
export const AI_ACTIONS_LOADING = 'Loading…'

/** The "Change notes" part, or, until its code is here, a line that says so. After a failed fetch each opening of the tab asks
 *  again: one attempt per press, never a loop. */
export function AiActionsSlot({ shown, ...props }) {
  const { status, Component } = useHeldModule(aiActionsModule)
  useEffect(() => { aiActionsModule.warm() }, [shown])
  if (Component) return <Component {...props} />
  const failed = status === 'failed'
  return (
    <p className={styles.waiting} role={failed ? 'alert' : 'status'}>
      {failed ? `${AI_ACTIONS_UNAVAILABLE} ${RELOAD_TO_RECOVER}` : AI_ACTIONS_LOADING}
      {failed && <PlainButton onClick={pageReload.run}>Reload</PlainButton>}
    </p>
  )
}

const ASK = ['notebook', 'Ask all notes']
const CHANGE = ['change', 'Change notes']
const READS = {
  notebook: 'Reads all your notes, their files and your saved passages.',
  change: 'You see every change first. Nothing is written until you apply it.',
}

/** @param asked  how often "Ask your Notebook" was chosen: that door opens on the question, whatever the window showed last */
export default function NotebookAiPanel({ id, open = true, asked = 0, onOpenNote, onClose, blockedNoteIds = null }) {
  // Read after a press, never for layout: the window is a sheet on touch and stands in the page elsewhere.
  const isTouch = useIsTouch()
  const [at, setAt] = useState('notebook')
  const [answered, setAnswered] = useState(asked)
  if (asked !== answered) { setAnswered(asked); setAt('notebook') }
  const [slot, setSlot] = useState(null)
  const [previewDoc, setPreviewDoc] = useState(null)
  const [capturedSource, setCapturedSource] = useState(null)
  const canChange = actionsOn()
  const part = (name) => (canChange ? { role: 'tabpanel', 'aria-label': name } : {})

  // The first field of the part it opens on, once for each opening: two frames, since a sheet takes focus for itself on the
  // frame after it opens.
  const focused = useRef(false)
  useEffect(() => { if (!open) focused.current = false }, [open])
  useEffect(() => {
    if (!slot || focused.current) return undefined
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        focused.current = true
        const win = slot.parentElement
        const first = [...win.querySelectorAll('[data-ai-first]')].find((el) => !el.closest('[hidden]'))
        ;(first || win.querySelector('[role="tab"][aria-selected="true"]'))?.focus()
      })
    })
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
  }, [slot])

  return (
    <>
      {open && (
        <section id={id} className={isTouch ? undefined : styles.section} aria-label="Ask your Notebook" data-notebook-ai-panel="">
          <PanelShell isTouch={isTouch} label="AI" onClose={() => onClose?.()}>
            <AiHead tabs={canChange ? [ASK, CHANGE] : [ASK]} at={at} onTab={setAt} onClose={() => onClose?.()} reads={READS[at]}
              help={at === 'notebook' ? <HelpAnswerLink faqId="notebook-ask" topic="What can Ask answer?" /> : null} />
            <div ref={setSlot} hidden={at !== 'notebook'} {...part(ASK[1])} />
            {canChange && (
              <div hidden={at !== 'change'} {...part(CHANGE[1])}>
                <AiActionsSlot shown={at === 'change'} blockedNoteIds={blockedNoteIds} />
              </div>
            )}
          </PanelShell>
        </section>
      )}
      {/* Drawn into the window from out here, so a key pressed in it comes this way and not past the window's own handler. */}
      <div className={styles.parts} onKeyDown={closeOnEscape(() => onClose?.())}>
        <AskPanel scope="notebook" slot={slot} onOpenNote={onOpenNote}
          onNavigate={(s, _r, { signal } = {}) => openSpanningCitation(s, {
            signal, openNote: onOpenNote, openDocument: setPreviewDoc, openCapturedSource: setCapturedSource,
          })} />
      </div>
      <DocumentPreviewSheet
        open={!!previewDoc}
        href={previewDoc?.href}
        name={previewDoc?.name}
        page={previewDoc?.page}
        onClose={() => setPreviewDoc(null)}
        excerpts={previewDoc?.emphasizeExcerpt ? [previewDoc.emphasizeExcerpt] : []}
        emphasizeExcerptId={previewDoc?.emphasizeExcerptId}
        documentId={previewDoc?.documentId}
        onOpenNote={onOpenNote}
      />
      <CapturedSourceSheet
        open={!!capturedSource}
        excerpt={capturedSource}
        onClose={() => setCapturedSource(null)}
        onOpenOwningNote={capturedSource ? () => {
          const noteId = capturedSource.noteId
          setCapturedSource(null)
          onOpenNote?.({ id: noteId })
        } : null}
      />
    </>
  )
}
