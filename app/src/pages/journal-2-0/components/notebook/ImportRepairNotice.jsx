// Plan F Task 10: the one-time notice for members whose imports lost pictures or files.
//
// Presentational only. NotebookTab reads `GET /api/j2/notes/import/repair-notice` once per page
// load and lazy-loads this file only when `show` is true, so a member with nothing to recover
// never fetches this chunk. Both buttons hand back to NotebookTab, which posts the dismiss: either
// way the notice never shows again.
import styles from './ImportRepairNotice.module.css'

export const REPAIR_NOTICE_HEADING = 'Some imported notes are missing pictures'

// Plan F final review M-2: the count covers every FILE import (Evernote, Notion and Obsidian
// exports, the generic Files importer for Markdown, Word and HTML, Keep, Logseq), so the copy names
// no single app: it must be true for every member it is shown to.
export function repairNoticeBody(lossNotes) {
  const lost = lossNotes === 1 ? '1 imported note' : `${lossNotes} imported notes`
  return `${lost} lost a picture or a file on the way in. Import the same files again to bring `
    + `${lossNotes === 1 ? 'it' : 'them'} back. Notes you have changed since are left as they are.`
}

export default function ImportRepairNotice({ lossNotes, onRecover, onDismiss }) {
  return (
    <section className={styles.notice} aria-labelledby="import-repair-notice-heading" data-testid="import-repair-notice">
      <h2 id="import-repair-notice-heading" className={styles.heading}>{REPAIR_NOTICE_HEADING}</h2>
      <p className={styles.body}>{repairNoticeBody(lossNotes)}</p>
      <div className={styles.actions}>
        <button type="button" className="btn btn-primary btn-sm" onClick={onRecover}>Import them again</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>Dismiss</button>
      </div>
    </section>
  )
}
