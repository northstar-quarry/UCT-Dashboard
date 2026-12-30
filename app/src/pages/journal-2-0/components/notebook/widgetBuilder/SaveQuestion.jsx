import { useEffect, useId, useRef } from 'react'
import { PickerHead } from './sections/Section'
import p from '../library/parts.module.css'
import styles from './WidgetBuilderSheet.module.css'

/**
 * Editing a widget that is in more than one note asks ONCE how to save (spec 5.2 step 4, §16.1):
 *
 *   "This widget is in 14 notes."   ( ) Update all 14 notes   ( ) Save as a new widget
 *
 * * Update all: the widget's placed revision moves; every placed copy (this note's included) keeps its snapshot and
 *   takes the new version on its next See it now. No note is written by the save.
 * * Save as a new widget: a new widget, used only by the note the builder was opened from.
 *
 * The preselected answer is the member's last answer for this widget; before there is one, a change to the name,
 * subtitle or colour only preselects "Update all", and a change to what is counted (filters, measures, split, range,
 * view) preselects "Save as a new widget" (`preselectAnswer`).
 */
export const UPDATE_ALL = 'update_all'
export const SAVE_NEW = 'save_new'

export function preselectAnswer({ lastAnswer, kind }) {
  if (lastAnswer === UPDATE_ALL || lastAnswer === SAVE_NEW) return lastAnswer
  return kind === 'display' ? UPDATE_ALL : SAVE_NEW
}

export const usedInSentence = (n) => `This widget is in ${n} notes.`

export default function SaveQuestion({ usedIn, answer, onAnswer, fromNote, busy, onConfirm, onBack }) {
  const setAnswer = onAnswer
  const name = useId()
  const first = useRef(null)
  useEffect(() => { first.current?.focus() }, [])
  const choice = (key, label, line) => (
    <label className={`${p.tick} ${styles.answer}`}>
      <input ref={answer === key ? first : null} type="radio" name={name} checked={answer === key}
        onChange={() => setAnswer(key)} />
      <span className={styles.optionText}>
        <span className={styles.optionLabel}>{label}</span>
        <span className={styles.optionMeta}>{line}</span>
      </span>
    </label>
  )
  return (
    <div className={styles.page}>
      <PickerHead title="Save your changes" onBack={onBack} />
      <p className={p.factsLead} id={`${name}-q`}>{usedInSentence(usedIn)}</p>
      <div role="radiogroup" aria-labelledby={`${name}-q`}>
        {choice(UPDATE_ALL, `Update all ${usedIn} notes`, 'Each note shows the new version the next time you press See it now.')}
        {choice(SAVE_NEW, 'Save as a new widget', fromNote
          ? 'Only this note changes. The other notes keep the widget as it was.' : 'The notes keep the widget as it was.')}
      </div>
      <div className={p.actions}>
        <button type="button" className={`${p.btn} ${p.main}`} disabled={busy} aria-busy={busy}
          onClick={() => onConfirm(answer)} data-save-confirm="">
          {answer === UPDATE_ALL ? `Update all ${usedIn} notes` : 'Save as a new widget'}
        </button>
      </div>
    </div>
  )
}
