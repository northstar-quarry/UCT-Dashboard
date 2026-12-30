import { NodeViewContent, NodeViewWrapper } from '@tiptap/react'
import UIcon from '../../../../components/ui/UIcon'
import styles from './AskInsertView.module.css'

/**
 * G-064 — the block holding an inserted Ask Notebook answer (spec §4.1, §8).
 * The label row is chrome (contentEditable=false); the body is the member's to
 * edit. Styles come through CSS-module classNames, never raw class names
 * (the trap NoteEditorPage.module.css:201-206 records).
 *
 * Wave 7 lane H (H2, ruling D-H1): the SAME node holds an accepted writing-help
 * result, told apart by its optional `action` attr. Its label reads
 * "AI · Rewrite · Sep 22, 2026"; the model and the time are its tooltip. ⛔ A node
 * WITHOUT `action` (every Ask insert, every wave-5 insert) takes the Ask branch below.
 */
export function insertedDateLabel(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Writing help's action, as the label says it. Unknown ⇒ '' (never a raw value). */
export const WRITING_HELP_ACTION_LABELS = Object.freeze({
  summarize: 'Summarize',
  rewrite: 'Rewrite',
  continue: 'Continue',
  translate: 'Translate',
  // Wave 11 lane 11C: a block an approved AI change set added ("Ask Notebook to
  // do something") -- the same node and label row, its own word.
  ai_change: 'AI change',
})

/**
 * Wave 11 lane 11A — AI-written blocks that are NOT writing help but carry the
 * same provenance shape (`action` + `model` on this node). A voice note's summary
 * reads "AI · Voice note summary · Sep 22, 2026". Kept apart from
 * WRITING_HELP_ACTION_LABELS on purpose: that map is pinned to writing help's own
 * four actions (tests/test_notebook_writing_help.py), and this one to the export's
 * `_AI_SUMMARY_ACTION_LABELS` (tests/test_notebook_voice_notes_export.py).
 */
export const AI_SUMMARY_ACTION_LABELS = Object.freeze({
  voice_summary: 'Voice note summary',
})

/** "AI · Rewrite · Sep 22, 2026" — only the parts that are known, and "AI" once. */
export function writingHelpLabel({ action, insertedAt }) {
  const act = WRITING_HELP_ACTION_LABELS[action] || AI_SUMMARY_ACTION_LABELS[action] || ''
  return [!act.startsWith('AI ') && 'AI', act, insertedDateLabel(insertedAt)].filter(Boolean).join(' · ')
}

export default function AskInsertView({ node }) {
  const { insertedAt, question, action, model } = node.attrs
  if (action) {
    const label = writingHelpLabel({ action, insertedAt })
    const summary = Boolean(AI_SUMMARY_ACTION_LABELS[action])
    const when = insertedAt && !Number.isNaN(new Date(insertedAt).getTime())
      ? new Date(insertedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : ''
    return (
      <NodeViewWrapper
        className={styles.block}
        data-type="ask-insert"
        role="group"
        aria-label={summary
          ? `AI-written summary by Compass: ${question || label}`
          : action === 'ai_change'
            ? `Added by an AI change set: ${question || label}`
            : `Written with Compass writing help: ${question || label}`}
      >
        <div
          className={styles.header}
          contentEditable={false}
          title={[question && `${summary ? 'Source' : 'Asked'}: ${question}`, ['Compass', model].filter(Boolean).join(', '), when].filter(Boolean).join(' · ')}
        >
          <UIcon name="sparkle" size={16} data-gold="" />
          <span>{label}</span>
        </div>
        <NodeViewContent className={styles.body} />
      </NodeViewWrapper>
    )
  }
  const date = insertedDateLabel(insertedAt)
  return (
    <NodeViewWrapper
      className={styles.block}
      data-type="ask-insert"
      role="group"
      aria-label={question ? `Answer from Ask Notebook to: ${question}` : 'Answer from Ask Notebook'}
    >
      <div className={styles.header} contentEditable={false} title={question ? `Question: ${question}` : undefined}>
        <UIcon name="sparkle" size={16} data-gold="" />
        <span>{['AI answer', date].filter(Boolean).join(' · ')}</span>
      </div>
      <NodeViewContent className={styles.body} />
    </NodeViewWrapper>
  )
}
