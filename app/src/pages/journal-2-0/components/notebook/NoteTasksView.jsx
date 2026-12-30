import { useId, useState } from 'react'
import useSWR from 'swr'
import { useNavigate } from 'react-router-dom'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import LoadFailed from '../LoadFailed'
import { TASK_GROUPS, dueLabel, groupTasks, noteTaskPath } from '../../lib/noteTasks'
import s from './page.module.css'
import v from './noteViews.module.css'
import styles from './NoteTasksView.module.css'

/**
 * Tasks across notes (wave 6, Phase 2) — every checklist item in the member's
 * notes, in one list: Overdue / Today / Upcoming / No date. A row opens its
 * note at that task (`?task=<index>`, see `lib/noteTasks.js`).
 *
 * ⛔ READ-ONLY IN V1, BY DECISION. There is no checkbox to tick here, and nothing
 * that looks like one. Ticking a task from this list would write into a note from
 * outside that note's editor — a second writer, which the offline layer resolves
 * by FORKING the note. The member ticks the task inside the note, where the editor
 * owns the write: the row opens it there.
 *
 * A due date comes from a `dateMention` inside the task (editor lane contract:
 * attr `date` = `YYYY-MM-DD`). Server: GET /api/j2/notes/tasks
 * (api/services/journal_two/note_tasks.py).
 */
async function fetcher(url) {
  const r = await fetch(url, { credentials: 'include' })
  if (!r.ok) throw new Error(`tasks ${r.status}`)
  return r.json()
}

const STATUSES = [
  { value: 'open', label: 'Open tasks' },
  { value: 'done', label: 'Done tasks' },
]

export default function NoteTasksView({ onOpenTask }) {
  const [status, setStatus] = useState('open')
  const { data, error, isLoading, mutate } = useSWR(
    `/api/j2/notes/tasks?status=${status}`, fetcher, { revalidateOnFocus: false },
  )
  const navigate = useNavigate()
  const headingId = useId()

  const open = (t) => {
    if (onOpenTask) onOpenTask(t.noteId, t.index)
    else navigate(noteTaskPath(t.noteId, t.index))
  }

  const tasks = data?.tasks ?? []
  const today = data?.today ?? ''

  let body
  if (isLoading && !data) {
    body = <p className={v.empty} role="status">Loading your tasks…</p>
  } else if (error && !data) {
    body = <LoadFailed what="your tasks" error={error} onRetry={() => mutate()} />
  } else if (tasks.length === 0) {
    body = (
      <p className={v.empty} role="status">
        {status === 'open'
          ? 'No open tasks. Add a checklist to any note and its items show here.'
          : 'No finished tasks yet.'}
      </p>
    )
  } else if (status === 'done') {
    // No `today`: a finished task is not overdue, so its date is said as a date.
    body = <TaskGroup label="Done" tasks={tasks} today="" onOpen={open} />
  } else {
    const groups = groupTasks(tasks, today)
    body = TASK_GROUPS.filter((g) => groups[g.key].length > 0).map((g) => (
      <TaskGroup key={g.key} label={g.label} tasks={groups[g.key]} today={today} onOpen={open} tone={g.key} />
    ))
  }

  return (
    <section className={`${v.view} ${styles.tasks}`} aria-labelledby={headingId} data-menus="theme">
      <h2 id={headingId} className="sr-only">Tasks</h2>
      <div className={v.bar} data-tour="tasks-list">
        <ChoiceMenu ariaLabel="Show" value={status} onChange={setStatus} options={STATUSES} />
        {data?.truncated && <span className={v.note}>{`The first ${tasks.length.toLocaleString()} tasks`}</span>}
      </div>
      <div className={styles.groups} data-tour="tasks-tick">{body}</div>
    </section>
  )
}

function TaskGroup({ label, tasks, today, onOpen, tone }) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className={v.looseHead} data-tour="tasks-group">
        {label}<span className={v.count}>{tasks.length}</span>
      </h3>
      <ul className={s.rows}>
        {tasks.map((t) => {
          const text = t.text || 'Untitled task'
          const due = dueLabel(t.due, today)
          return (
            <li key={`${t.noteId}:${t.index}`}>
              <button type="button" className={s.row} onClick={() => onOpen(t)}
                aria-label={`${text}${due ? `, ${due.toLowerCase()}` : ''}. Open “${t.noteTitle}”`}>
                <span className={s.rowMain}>
                  <span className={`${styles.text} ${t.checked ? styles.done : ''}`}>{text}</span>
                  <span className={styles.from}>{t.noteTitle}</span>
                </span>
                {due && <span className={`${s.rowEnd} ${tone === 'overdue' ? styles.late : ''}`}>{due}</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
