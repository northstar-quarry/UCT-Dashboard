// What an import did, in this order: how many notes arrived, where they are, what did not make it and why, then what was
// left as it was. The window's title carries the same verdict (`REPORT_TITLES`), and a run that saved nothing never shows
// a tick. ⛔ A reason is said in plain words: a status code or a browser's own sentence is turned into one here.
import UIcon from '../../../../../components/ui/UIcon'
import { importNoticeText, MEDIA_RETRY_MAX_ATTEMPTS, OPEN_ORIGINAL } from '../../../lib/importNoticeText'
import p from '../library/parts.module.css'
import s from '../page.module.css'
import styles from './ImportWizard.module.css'

/** runImport outcomes of a note that is in the notebook after the run (the headline's count,
 *  and the folder rows' arrived/needs attention split). Plan B Task 11 adds `recovered`. */
export const ARRIVED_OUTCOMES = new Set(['created', 'updated', 'recovered'])

export const REPORT_TITLES = Object.freeze({
  done: 'Import complete',
  partly: 'Imported, with some left out',
  failed: 'Nothing was imported',
  nothing: 'Nothing new to import',
  stopped: 'Import stopped',
})

/** Which of those a run was. `arrived`: how many of its notes are in the notebook because of it. */
export function reportKind(result, arrived) {
  if (result.stopped) return 'stopped'
  const lost = Object.values(result.outcomes || {}).some((o) => o === 'failed' || o === 'batch_failed')
    || result.failures?.length > 0 || result.failedBatches?.length > 0
  if (arrived > 0) return lost ? 'partly' : 'done'
  return lost ? 'failed' : 'nothing'
}

/** Why a group of notes was not saved, in plain words. */
export function whyNotSaved(reason) {
  const text = String(reason || '')
  const status = Number(/HTTP (\d{3})/.exec(text)?.[1]) || 0
  if (status === 401 || status === 403) return 'You are signed out. Sign in, then try again.'
  if (status === 413) return 'They are too large to send in one go. Import fewer files at a time.'
  if (status === 429) return 'Too many requests at once. Wait a minute, then try again.'
  if (status >= 500) return 'The server could not save them just now.'
  if (status) return /HTTP \d{3}: ([A-Z].*)/.exec(text)?.[1] || 'The server did not accept them.'
  if (/reply could not be read/.test(text)) return 'They were sent, but the answer was lost, so some may be in your Notebook already.'
  return 'The connection was lost while sending them.'
}

/** Why ONE note is not whole: the server's own sentence, or what the saving of its pictures and links ran into. */
function whyNote(reason) {
  const text = String(reason || '')
  if (/^saving final content failed/.test(text)) return 'its pictures and links could not be saved'
  if (/HTTP \d{3}|^[A-Za-z]*Error:/.test(text)) return 'it could not be saved'
  return text
}

// Fix round 1, M1: a report list shows its first REPORT_LIST_CAP rows and says how many more
// there are, so a 3,000-picture failure never renders 3,000 rows and never hides the count.
const REPORT_LIST_CAP = 50

function ReportList({ items, keyOf, renderItem }) {
  const shown = items.slice(0, REPORT_LIST_CAP)
  const more = items.length - shown.length
  return (
    <ul className={styles.lines}>
      {shown.map((item, i) => <li key={keyOf(item, i)}>{renderItem(item)}</li>)}
      {more > 0 && <li>and {more} more</li>}
    </ul>
  )
}

function Part({ title, note, children }) {
  return (
    <section aria-label={title}>
      <h3 className={s.sectionTitle}>{title}</h3>
      {note && <p className={p.note}>{note}</p>}
      {children}
    </section>
  )
}

const notes = (n) => `${n} note${n === 1 ? '' : 's'}`
const allAre = (n) => (n === 1 ? 'The note is' : n === 2 ? 'Both notes are' : `All ${n} notes are`)
const MARK = {
  done: ['check', styles.good], partly: ['warning', styles.warn], stopped: ['warning', styles.warn], failed: ['warning', styles.bad],
}

/** The offer of a live chart in the imported notes that name a ticker (spec §8.1): opt-in, and undone from here. */
function Charts({ scan, apply, onApply, onDismiss, onUndo }) {
  if (scan?.status === 'scanning') return <p className={p.note} role="status">Checking your notes for tickers…</p>
  if (scan?.status === 'ready' && !apply) {
    return (
      <Part title={`${notes(scan.candidates.length)} name${scan.candidates.length === 1 ? 's' : ''} a ticker. Add its live chart?`}
        note="The chart goes at the end of the note. Nothing else changes, and you can undo it here.">
        <div className={styles.dropButtons}>
          <button type="button" className={p.btn} onClick={onApply}>Add live charts</button>
          <button type="button" className={`${p.btn} ${p.ghost}`} onClick={onDismiss}>Not now</button>
        </div>
      </Part>
    )
  }
  if (apply?.status === 'applying') return <p className={p.note} role="status">Adding charts: {apply.done} of {apply.total}…</p>
  if (apply?.status === 'undoing') return <p className={p.note} role="status">Undoing…</p>
  if (apply?.status === 'undone') {
    return (
      <p className={p.note} role="status">
        Undone. The charts are out of your notes again.
        {apply.undoFailures?.length > 0 && ` ${apply.undoFailures.length} could not be taken out: remove them in the note.`}
      </p>
    )
  }
  if (apply?.status !== 'done') return null
  const charts = apply.records.length
  return (
    <Part title={`Added ${charts} live chart${charts === 1 ? '' : 's'} to ${notes(new Set(apply.records.map((r) => r.noteId)).size)}`}
      note={apply.failures.length > 0 ? `No chart for ${apply.failures.map((f) => f.name).join(', ')}.` : null}>
      {/* ⛔ The undo holds each note's exact pre-enrichment body in component state, so it dies when this window closes.
          Saying so costs one sentence and turns a hidden limit into an informed choice. */}
      {charts > 0 && (
        <>
          <p className={p.note} data-testid="enrich-undo-window">You can undo this until you close this window.</p>
          <div className={styles.dropButtons}><button type="button" className={p.btn} onClick={onUndo}>Undo</button></div>
        </>
      )}
    </Part>
  )
}

export default function ImportReport({ result, kind, docs, folders, arrived, attention, excluded, warnings, scan, apply, onApply, onDismiss, onUndo }) {
  // The notes of the groups that were not saved, by name; the reasons once each.
  const unsaved = docs.filter((d) => result.outcomes?.[d.importKey] === 'batch_failed')
  const reasons = [...new Set((result.failedBatches || []).map((b) => whyNotSaved(b.reason)))]
  const lostCount = unsaved.length || (result.failedBatches || []).reduce((n, b) => n + (b.notes || 0), 0)
  const kinds = [[result.created, 'new'], [result.updated, 'updated'], [result.recovered, 'recovered'], [result.skipped, 'unchanged']]
    .filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`)
  // Said unless the headline says it already: every note that arrived is new.
  const told = kind !== 'nothing' && kinds.length > 0 && !(kinds.length === 1 && result.created > 0)
  const headline = kind === 'nothing'
    ? (result.skipped ? `${allAre(result.skipped)} in your Notebook already.` : 'Your Notebook is as it was.')
    : kind === 'failed' ? (reasons[0] || 'None of the notes could be saved.')
      : kind === 'stopped' && !arrived ? 'No note was finished before you stopped.'
        : `Imported ${notes(arrived)}${attention > 0 ? ` (${attention} need${attention === 1 ? 's' : ''} attention)` : ''}.`
  const [icon, tint] = MARK[kind] || []
  const landed = folders.filter((f) => f.arrived + f.unchanged > 0 || kind !== 'failed')
  return (
    <div className={p.stack} data-import-report={kind}>
      <div>
        <p className={styles.lead}>
          {icon && <UIcon name={icon} size={20} gold={false} className={tint} />}
          {headline}
        </p>
        {told && <p className={p.note}>{kinds.join(', ')}</p>}
        {kind === 'failed' && <p className={p.note}>Nothing was added to your Notebook, and nothing in it was changed.</p>}
        {kind === 'stopped' && (
          <p className={p.note} role="status">
            You stopped this import. What was saved before that is in your Notebook. The rest comes in when you import the
            same files again; nothing is added twice.
          </p>
        )}
      </div>

      {/* The arrival screen (spec §9): what came across, by folder — derived straight from the server's answers, never the
          review's pre-import guess. */}
      {kind !== 'failed' && kind !== 'nothing' && landed.length > 0 && (
        <ul className={s.rows} aria-label="By folder">
          {landed.map((f) => (
            <li key={f.label} className={s.row}>
              <span className={s.rowTitle}>{f.label}</span>
              <span className={s.rowEnd}>
                {[f.arrived && `${f.arrived} arrived`, f.unchanged && `${f.unchanged} unchanged`,
                  f.attention && `${f.attention} need${f.attention === 1 ? 's' : ''} attention`].filter(Boolean).join(', ') || 'none arrived'}
              </span>
            </li>
          ))}
        </ul>
      )}

      {(lostCount > 0 || result.failures?.length > 0) && (
        <Part title={kind === 'failed' ? 'Not imported' : 'Needs attention'}
          note={kind === 'failed' ? null : 'Importing the same files again tries only these. Nothing is added twice.'}>
          {lostCount > 0 && kind !== 'failed' && <p className={styles.reason}>{`${notes(lostCount)} not saved. ${reasons.join(' ')}`}</p>}
          {unsaved.length > 0 && <ReportList items={unsaved} keyOf={(d) => d.importKey} renderItem={(d) => d.title || 'Untitled'} />}
          {result.failures?.length > 0 && (
            <ReportList items={result.failures} keyOf={(f, i) => `${f.name}-${i}`}
              renderItem={(f) => <><b>{f.name}</b>: {whyNote(f.reason)}</>} />
          )}
        </Part>
      )}

      {/* Fix round 1, I2: saved at confirm, but the Stop cut off their pictures and links, so they are never counted as
          imported above. */}
      {result.unfinished?.length > 0 && (
        <Part title="Stopped before finishing" note="Import the same files again to finish them.">
          <ReportList items={result.unfinished} keyOf={(u) => u.importKey} renderItem={(u) => u.name} />
        </Part>
      )}

      {result.notices?.length > 0 && (
        <Part title="Couldn't be copied">
          <ReportList items={result.notices} keyOf={(n, i) => `${n.importKey}-${i}`} renderItem={(n) => (
            <>
              <b>{n.note}</b>: {importNoticeText({ reason: n.reason, name: n.name, attempts: MEDIA_RETRY_MAX_ATTEMPTS })}
              {n.sourceUrl && <> <a className={p.link} href={n.sourceUrl} target="_blank" rel="noopener noreferrer">{OPEN_ORIGINAL}</a></>}
            </>
          )} />
        </Part>
      )}

      {result.keptEdited?.length > 0 && (
        <Part title="Kept as you edited them" note="You have changed these since they were imported, so they were left as they are.">
          <ReportList items={result.keptEdited} keyOf={(k) => k.importKey} renderItem={(k) => k.name} />
        </Part>
      )}

      {result.unconnectedLinks?.length > 0 && (
        <Part title="Links not connected yet" note="They connect by themselves when the note they point to is imported.">
          <ReportList items={result.unconnectedLinks} keyOf={(l, i) => `${l.note}-${i}`} renderItem={(l) => <><b>{l.note}</b>: “{l.text}”</>} />
        </Part>
      )}

      {/* Honest failure reporting (spec §9): what the reader left out, carried over from the review so it is still here
          once the import has finished. */}
      {(warnings.length > 0 || excluded > 0) && (
        <Part title="Not in this import">
          <ul className={styles.lines}>
            {excluded > 0 && <li>{`${notes(excluded)} you left out on the review`}</li>}
            {warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </Part>
      )}

      <Charts scan={scan} apply={apply} onApply={onApply} onDismiss={onDismiss} onUndo={onUndo} />
    </div>
  )
}
