// The Notebook's Export window — the exit that makes the entrance possible. Every note this
// member owns, in ONE archive, in the format they choose (wave 8 lane 8C adds the choice:
// Markdown — the default, and the SAME shape the import wizard reads back — a web page,
// lossless JSON, or Word). Nobody moves a decade of notes into a product they cannot
// leave, so this must be as easy to find as the import affordance it sits next to.
//
// The server build can take real time on a large library (the export routes stream a temp
// file back rather than holding the whole archive in memory), so the wait is never silent:
// a line says what is happening the whole time, and Cancel (or the ×, or Escape) stops it
// and leaves the window open, so a stray key never looks like a finished export.
import { useRef, useState } from 'react'
import { DEFAULT_EXPORT_FORMAT, EXPORT_FORMATS, notebookExportUrl, saveResponse } from './exportFormats'
import { CancelButton, ChoiceField, FormWindow, MainButton } from '../../formParts'
import f from '../../formParts.module.css'
import HelpAnswerLink from '../HelpAnswerLink'
import plainReason from '../../../lib/plainReason'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../../lib/notebookTelemetry'
import styles from './ExportDialog.module.css'

const BUSY = 'An export of your notes is running already. Wait a moment and try again.'
const FAILED = "Your notes couldn't be put together just now. Try again."
const FORMATS = EXPORT_FORMATS.map(({ id, label }) => ({ value: id, label }))

/** Why the server did not send the file, when it says so. */
async function refusal(res) {
  if (res.status === 429) return BUSY
  try { return (await res.json())?.detail } catch { return null }
}

export default function ExportDialog({ open, onClose }) {
  const [step, setStep] = useState('idle') // idle | running | done
  const [problem, setProblem] = useState('')
  // Kept while the page is open: a member who exports twice usually wants the same format twice.
  const [format, setFormat] = useState(DEFAULT_EXPORT_FORMAT)
  const asked = useRef(null)
  if (!open) return null

  const close = () => {
    setStep('idle')
    setProblem('')
    if (step === 'running') asked.current?.abort()
    else onClose?.()
  }
  const download = async () => {
    const ctl = new AbortController()
    asked.current = ctl
    setStep('running')
    setProblem('')
    try {
      const res = await fetch(notebookExportUrl(format), { credentials: 'include', signal: ctl.signal })
      if (!res.ok) throw new Error((await refusal(res)) || '')
      if (ctl.signal.aborted) return
      await saveResponse(res, 'notebook-export.zip')
      // Wave 10 (10D, R-16): the whole notebook left as a file.
      trackNotebookEvent(NOTEBOOK_EVENTS.EXPORT_USED, { format, scope: 'notebook' })
      setStep('done')
    } catch (err) {
      if (ctl.signal.aborted) return
      setProblem(plainReason(err, FAILED))
      setStep('idle')
    }
  }

  return (
    <FormWindow title="Export your notebook" width={460} onClose={close} dismissOnBackdrop={step !== 'running'} problem={problem}
      foot={step === 'done' ? <MainButton autoFocus onClick={close}>Done</MainButton> : (
        <>
          <CancelButton onClick={close} />
          <MainButton onClick={download} disabled={step === 'running'}>{step === 'running' ? 'Preparing…' : 'Download'}</MainButton>
        </>
      )}>
      <div className={styles.body}>
        {step !== 'done' && (
          <>
            <p className={styles.words}>
              Every note in one zip file, in your folders, with its pictures and files.
              {/* S14: this feature's "?" opens its own Quick Answer. */}
              <HelpAnswerLink faqId="notebook-export-formats" topic="what each export format keeps" />
            </p>
            <ChoiceField label="Format" value={format} options={FORMATS} onChange={(v) => { setFormat(v); setProblem('') }}
              hint={EXPORT_FORMATS.find((x) => x.id === format)?.keeps} />
          </>
        )}
        <p role="status" className={styles.words}>
          {step === 'running' && 'Getting your notes ready. A big notebook can take a minute.'}
          {step === 'done' && 'Your download has started.'}
        </p>
        {step === 'idle' && <p className={f.facts}>One note as a PDF or a picture: open it, then Export in its options.</p>}
      </div>
    </FormWindow>
  )
}
