// app/src/components/ReportThis.jsx: the quiet "Report this" beside a line that says something did not work
// (Help, 2026-12-26). It opens the report panel over the page with what the member was told already in the box, so
// one press on Send is a report. The panel adds the page and the requests that failed by itself (lib/reportTrail.js),
// so the team sees WHICH read failed without the member having to say.
// It imports the Help door only (components/feedbackDoor.js: no words, no panel code), so it costs the caller's
// chunk a few lines. A link, never a second button: Retry stays the one thing an error block asks for.
// Its words are in reportThisWords.js.
import { feedbackMenuMounted, openReport } from './feedbackDoor'
import { REPORT_THIS_HREF, REPORT_THIS_LABEL, reportWords } from './reportThisWords'
import styles from './ReportThis.module.css'

// `onOpen`: told once the panel was asked for (the toast closes itself so it does not sit over the box).
export default function ReportThis({ said = '', className = '', onOpen }) {
  const report = (e) => {
    // no host (a page outside the shell): the link goes to the Support page's form by itself
    if (!feedbackMenuMounted()) return
    e.preventDefault()
    openReport({ kind: 'problem', prefill: reportWords(said), returnTo: e.currentTarget })
    onOpen?.()
  }
  return (
    <a className={className ? `${styles.link} ${className}` : styles.link} href={REPORT_THIS_HREF} data-report-this=""
      onClick={report}>
      {REPORT_THIS_LABEL}
    </a>
  )
}
