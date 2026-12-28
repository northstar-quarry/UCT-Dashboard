// P3b Task 6: "In use" -- a style's approved example notes, shown in the surface P3a already uses to show one style in
// full (its Preview, ruling P3b-R7; there is no style item page). One example after another: its title and its STORED
// body (the server's example reduction, ruling P3b-R13), rendered read-only by the library's own renderer
// (TemplatePreview's DocBody, the one the author's preview sheet uses). Its images are on the gallery image route, as
// the server stored them: the approved copies, which any paid member may load.
// Nothing at all when the style has no examples, or when the server sent none (the switch off, an older pod).
// P3b-F-R8 (final review M-7, spec §P3.3): each example carries its own small Report control, the library's ONE report
// flow (`ReportSheet`: the same reasons, the same sentences, `reportGalleryTemplate` against THIS example's id), so a
// sanitizer miss a member spots is reported against the example, never only against the whole style. The sentence
// the report answers with stays with the example, and focus goes back to the Report button.
// ⛔ Lazy-only: StyleItemPreview.jsx imports this, and TemplateGallery.jsx (a lazy chunk) imports that. ReportSheet
//    comes from TemplateGallery.jsx, as StyleLibraryCard's does: the same lazy chunk.
import { useId, useRef, useState } from 'react'
import { DocBody } from '../TemplatePreview'
import { ReportSheet } from '../TemplateGallery'
import styles from '../TemplateGallery.module.css'
import p from '../library/parts.module.css'

export const IN_USE_HEADING = 'In use'
export const IN_USE_NOTE = 'Notes its author wrote with this template, reviewed by UCT. Amounts and account details are replaced.'
export const REPORT_EXAMPLE_LABEL = 'Report'

function ExampleCard({ example, reportable }) {
  const uid = useId()
  const [reporting, setReporting] = useState(false)
  const [said, setSaid] = useState(null)
  const reportBtnRef = useRef(null)
  return (
    <li className={styles.inUseItem} data-example-in-use={example.id}>
      <div className={styles.inUseHead}>
        <h4 className={p.cardTitle} id={`${uid}-title`}>{example.title}</h4>
        {reportable && (
          <button type="button" ref={reportBtnRef} className={`${p.btn} ${p.ghost}`}
            onClick={() => { setSaid(null); setReporting(true) }}
            aria-label={`Report ${example.title}`} data-example-report={example.id}>
            {REPORT_EXAMPLE_LABEL}
          </button>
        )}
      </div>
      <DocBody body={example.bodyJson} />
      {reporting && <ReportSheet item={example} onClose={() => setReporting(false)} onDone={setSaid} returnFocusTo={reportBtnRef} />}
      {said && <p className={p.note} role="status">{said}</p>}
    </li>
  )
}

/** `reportable`: whether the reader may report these examples (false for the style's own author, whose they are). */
export default function ExamplesInUse({ examples, reportable = true }) {
  const uid = useId()
  if (!Array.isArray(examples) || !examples.length) return null
  return (
    <section className={p.stack} aria-labelledby={`${uid}-in-use`} data-examples-in-use="">
      <h3 className={p.sectionTitle} id={`${uid}-in-use`}>{IN_USE_HEADING}</h3>
      <p className={p.note}>{IN_USE_NOTE}</p>
      <ul className={styles.list}>
        {examples.map((e) => <ExampleCard key={e.id} example={e} reportable={reportable} />)}
      </ul>
    </section>
  )
}
