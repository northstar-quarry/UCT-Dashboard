import { useId } from 'react'
import ToolEditor from './ToolEditor'
import {
  CHECK, COPY, TRACKER_DAYS, charCount, TRACKER_KINDS, UNIT_MAX, blankTracker, checkTracker, kindWords, errProps, trackerBody, trackerDraft,
} from './toolEditorLib'
import { ErrorLine, Setting } from './fields'
import p from '../library/parts.module.css'
import styles from './routines.module.css'

/**
 * The tracker editor (spec 7, Task 9.16): the name, the type ("Yes / no", "Number", "1-5 scale", "Duration"; fixed
 * once the tracker is made, with the server's own sentence), a unit for a number (at most 16 characters, refused as
 * it is typed and never sent longer), and the days it logs ("Trading days", the default, or "Any day").
 * The check-in trackers (mood, focus) open read-only: "Mood and focus come from your check-ins."
 */
export const TRACKER_SPEC = Object.freeze({
  kind: 'tracker',
  titles: { new: COPY.newTracker, edit: COPY.editTracker, view: 'Tracker' },
  archivedText: COPY.archivedTracker,
  blank: blankTracker,
  fromTool: trackerDraft,
  body: trackerBody,
  check: checkTracker,
  // The unit's length is said as it is typed, beside the field, not only at Save.
  liveCheck: (d) => (d.kind === 'number' && charCount(d.unit.trim()) > UNIT_MAX ? { unit: checkTracker(d).unit } : null),
})

export default function TrackerEditorSheet({ trackerId = null, ...rest }) {
  return (
    <ToolEditor spec={TRACKER_SPEC} toolId={trackerId} {...rest}
      renderForm={(form) => <TrackerForm {...form} />}
      renderSummary={(tool) => <TrackerSummary tool={tool} />} />
  )
}

function TrackerSummary({ tool }) {
  const days = TRACKER_DAYS.find(([k]) => k === tool.settings?.days)?.[1] || TRACKER_DAYS[0][1]
  return (
    <div className={p.facts}>
      <p className={p.sectionTitle}>{tool.name}</p>
      <p className={p.note}>{`${kindWords(tool.kind)}${tool.unit ? ` (${tool.unit})` : ''} · ${days}`}</p>
      {tool.readOnly === true && <p className={p.factsLead}>{COPY.builtin}</p>}
    </div>
  )
}

function TrackerForm({ draft, setDraft, error, mode }) {
  const id = useId()
  const errName = error('name')
  const errKind = error('kind')
  const errUnit = error('unit')
  return (
    <div className={styles.form}>
      <div className={p.field} data-field-box="">
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} className={p.input} value={draft.name} data-field="name" autoComplete="off"
          onChange={(e) => { const name = e.target.value; setDraft((d) => ({ ...d, name })) }} {...errProps(errName)} />
        <ErrorLine e={errName} />
      </div>

      <div className={p.settings}>
        {mode === 'new' ? (
          <Setting name="Type" field="kind" value={draft.kind} options={TRACKER_KINDS} error={errKind}
            onChange={(kind) => setDraft((d) => ({ ...d, kind }))} />
        ) : (
          <div data-field-box="">
            <div className={p.setting} role="group" tabIndex={-1} data-field="kind" aria-labelledby={`${id}-type`}
              aria-describedby={errKind ? errKind.id : `${id}-fixed`}>
              <span className={p.settingName} id={`${id}-type`}>Type</span>
              <span>{kindWords(draft.kind)}</span>
            </div>
            {errKind ? <ErrorLine e={errKind} /> : <p className={p.note} id={`${id}-fixed`}>{CHECK.kindFixed}</p>}
          </div>
        )}
        <Setting name="Days it logs" field="days" value={draft.days} options={TRACKER_DAYS} error={error('days')}
          onChange={(days) => setDraft((d) => ({ ...d, days }))} />
      </div>

      {draft.kind === 'number' && (
        <div className={p.field} data-field-box="">
          <label htmlFor={`${id}-unit`}>Unit</label>
          <input id={`${id}-unit`} className={p.input} value={draft.unit} data-field="unit" autoComplete="off"
            aria-describedby={[`${id}-unit-hint`, errUnit?.id].filter(Boolean).join(' ')}
            aria-invalid={errUnit ? true : undefined}
            onChange={(e) => { const unit = e.target.value; setDraft((d) => ({ ...d, unit })) }} />
          <p className={p.note} id={`${id}-unit-hint`}>{`Optional, like hours or pages. Up to ${UNIT_MAX} characters.`}</p>
          <ErrorLine e={errUnit} />
        </div>
      )}
    </div>
  )
}
