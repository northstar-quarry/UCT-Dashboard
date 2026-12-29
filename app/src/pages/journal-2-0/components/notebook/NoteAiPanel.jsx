// The note's one AI window, behind the header's "AI" button: ask about this note, ask the whole Notebook, or get help with
// the writing. One at a time, with one line that says what it reads. The parts stay mounted while the window is closed and
// draw into it only while it is open, so an answer or a draft is still there when it is opened again.
//
// A chunk of its own, held by EditorToolSlots.jsx (`NoteAiSlot`): the note opens without it.
import { useEffect, useRef, useState } from 'react'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import AiHead from './AiHead'
import AskPanel, { PanelShell } from './AskPanel'
import { closeOnEscape } from './askPanelAnchor'
import HelpAnswerLink from './HelpAnswerLink'
import WritingHelp from './WritingHelpPanel'
import styles from './NoteAiPanel.module.css'

const ASK = [['note', 'Ask this note'], ['notebook', 'Ask all notes']]
const WRITING = ['writing', 'Writing help']
const READS = { note: 'Reads this note only.', notebook: 'Reads all your notes, their files and your saved passages.' }
const HELP = <HelpAnswerLink faqId="notebook-ask" topic="What can Ask answer?" />

/**
 * @param open / tab / turn   whether it is open, which part it shows, and how often it was asked for (a new press of a door
 *   puts the cursor back in the question field)
 * @param writing             writing help is offered on this note
 * @param drawTab             `(id, props, name) => ReactNode`: the editor page draws the tabs, which carry its walkthrough's marks
 * @param onOpenAny           opens a source of an answer from the whole Notebook
 */
export default function NoteAiPanel({
  open, tab, turn, onTab, onClose, writing, drawTab, editor, noteId, getEditorDoc, onNavigate, onOpenAny, onInsert,
  onOpenNote, captureWriting, onAcceptDraft,
}) {
  // Read after a press, never for layout: the window is a sheet on touch and hangs from its button elsewhere.
  const isTouch = useIsTouch()
  const [slot, setSlot] = useState(null)
  const tabs = writing ? [...ASK, WRITING] : ASK
  const at = tabs.some(([id]) => id === tab) ? tab : 'note'
  // Two frames: a sheet takes focus for itself on the frame after it opens.
  const tabsRef = useRef(null)
  useEffect(() => {
    if (!slot) return undefined
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        (slot.querySelector('[data-ai-first]') || tabsRef.current?.querySelector('[aria-selected="true"]'))?.focus()
      })
    })
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
  }, [slot, turn])

  return (
    <>
      {open && (
        <PanelShell isTouch={isTouch} label="AI" onClose={onClose}>
          <AiHead tabs={tabs} at={at} onTab={onTab} onClose={onClose} reads={READS[at]} help={HELP} drawTab={drawTab} tabsRef={tabsRef} />
          <div ref={setSlot} className={styles.part} role="tabpanel" aria-label={tabs.find(([id]) => id === at)[1]} />
        </PanelShell>
      )}
      {/* Drawn into the window from out here, so a key pressed in a part comes this way and not past the window's own handler. */}
      <div className={styles.parts} onKeyDown={closeOnEscape(onClose)}>
        <AskPanel scope="note" target={noteId} slot={at === 'note' ? slot : null} getEditorDoc={getEditorDoc}
          onNavigate={onNavigate} onInsert={onInsert} />
        <AskPanel scope="notebook" slot={at === 'notebook' ? slot : null} onNavigate={onOpenAny} onInsert={onInsert}
          onOpenNote={onOpenNote} />
        {writing && (
          <WritingHelp slot={at === 'writing' ? slot : null} editor={editor} noteId={noteId} capture={captureWriting}
            onAccept={onAcceptDraft} onDone={onClose} />
        )}
      </div>
    </>
  )
}
