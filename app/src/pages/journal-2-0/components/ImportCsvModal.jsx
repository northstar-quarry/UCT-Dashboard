/**
 * Import trades from a CSV file, in one window: choose the file, say which column is which (only when the file is not
 * recognized), look at what was read. Nothing is written before the button of the last step.
 *
 * `onConfirmed(imported, skipped)`: trades came in. When none did the window stays open and says why.
 */
import { useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import CsvColumnMapper from './CsvColumnMapper'
import { CancelButton, ChoiceField, FormWindow, MainButton, PlainButton } from './formParts'
import { plural } from './analytics/partWords'
import { badRows, columnsMissing, formatName, guessColumns, listed, whyNothing } from './importWords'
import { downloadPreMatchedTemplate, downloadRawExecutionsTemplate } from '../lib/csvTemplates'
import { accountForNew } from '../lib/tradingMode'
import { money, dateWord } from '../../../lib/journal-2-0'
import f from './formParts.module.css'
import s from './ImportCsvModal.module.css'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_TRADES = 10_000   // what the server takes at once
const SHOWN = 20
const SHOWN_BAD = 50

// The exports of other journals: an import of one is counted (import_preset_used).
const PRESET_FORMATS = new Set(['tradezella', 'tradervue', 'tradersync'])

const KNOWN = [
  ['TradeZella', 'Trade log'],
  ['Tradervue', 'Generic, or one row per fill'],
  ['TraderSync', 'Trades'],
  ['Schwab', 'Transactions, from the website'],
  ['IBKR', 'Trade Confirmation, stocks only'],
  ['E*TRADE', 'Portfolio download, bought and sold'],
]

// A refused request as an Error. When the server refused it for its SIZE (413) the
// error carries the server's own sentence in `reason` ("File exceeds 10 MB limit"):
// that is the one failure "try again" cannot fix, so the window says it.
async function refusalOf(res) {
  let detail = null
  try {
    const body = await res.json()
    if (typeof body?.detail === 'string') detail = body.detail
  } catch { /* not JSON: the status is all there is */ }
  const err = new Error(detail || `${res.status}`)
  err.reason = res.status === 413 ? detail : null
  err.notCsv = res.status === 400
  return err
}

const asSentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`)
// The ONLY text taken from a failure is `reason`, which `refusalOf` sets for one case alone. The exception's message never
// reaches the member (rawErrorSurface.test.js), so what is said is put together here and not inside a catch.
const sizeReason = (err) => (typeof err?.reason === 'string' && err.reason ? err.reason : null)
const failedWords = (reason, outcome, otherwise) => (reason ? `${asSentence(reason)} ${outcome}` : `${outcome} ${otherwise}`)
const NOT_CSV = 'This does not look like a CSV file: in Excel or Google Sheets, save it as CSV first.'

async function ask(url, form) {
  const res = await fetch(url, { method: 'POST', credentials: 'include', body: form })
  if (!res.ok) throw await refusalOf(res)
  return res.json()
}

/** Where the file is chosen or dropped. */
function FilePicker({ busy, name, onFile }) {
  const [over, setOver] = useState(false)
  const drag = (on) => (e) => { e.preventDefault(); e.stopPropagation(); setOver(on) }
  return (
    <label className={s.drop} data-over={over || undefined} data-busy={busy || undefined}
      onDragOver={drag(true)} onDragLeave={drag(false)} onDrop={(e) => { drag(false)(e); if (!busy) onFile(e.dataTransfer.files?.[0]) }}>
      <input type="file" className="sr-only" accept=".csv,text/csv" aria-label="Choose a CSV file" disabled={busy}
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; onFile(file) }} />
      <UIcon name="upload" size={20} gold={false} />
      {busy ? <span role="status">Reading {name}…</span> : <span><strong>Choose a CSV file</strong><span className={s.dropWords}> or drop it here</span></span>}
      <small>Up to 10 MB</small>
    </label>
  )
}

function BadRows({ rows }) {
  return (
    <ul className={s.rows}>
      {rows.slice(0, SHOWN_BAD).map(({ row, words }) => <li key={row}><span>Row {row}</span><span>{words}</span></li>)}
      {rows.length > SHOWN_BAD && <li>and {(rows.length - SHOWN_BAD).toLocaleString('en-US')} more</li>}
    </ul>
  )
}

/** The rows that stay out, as one line that opens. */
function SkippedRows({ rows }) {
  return (
    <details className={s.bad}>
      <summary><UIcon name="chevronRight" size={12} gold={false} />{plural(rows.length, 'row')} could not be read</summary>
      <BadRows rows={rows} />
    </details>
  )
}

/** The first trades of the file as they were read. */
function Trades({ trades }) {
  return (
    <div className={s.tableBox}>
      <table className={s.table} aria-label="Trades in the file">
        <thead>
          <tr>
            <th scope="col">Symbol</th><th scope="col" data-spare="">Side</th><th scope="col" data-spare="" data-number="">Shares</th>
            <th scope="col" data-spare="">Entry date</th><th scope="col" data-number="">Entry</th><th scope="col" data-spare="">Exit date</th><th scope="col" data-spare="" data-number="">Exit</th>
          </tr>
        </thead>
        <tbody>
          {trades.slice(0, SHOWN).map((t, i) => (
            <tr key={i}>
              <td><strong>{t.symbol}</strong><span className={s.under}>{t.side}, <span data-private="short">{t.shares}</span> shares</span></td>
              <td data-spare="">{t.side}</td>
              <td data-spare="" data-number=""><span data-private>{t.shares}</span></td>
              <td data-spare="">{dateWord(t.entryDate)}</td>
              <td data-number="">{/* privacy: price */ money(t.entryPrice)}<span className={s.arrow}> to {/* privacy: price */ money(t.exitPrice)}</span><span className={s.under}>{dateWord(t.entryDate)} to {dateWord(t.exitDate)}</span></td>
              <td data-spare="">{dateWord(t.exitDate)}</td>
              <td data-spare="" data-number="">{/* privacy: price */ money(t.exitPrice)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {trades.length > SHOWN && <p className={f.facts}>and {plural(trades.length - SHOWN, 'more trade')}</p>}
    </div>
  )
}

export default function ImportCsvModal({ onConfirmed, onClose }) {
  const { accountId, accounts } = useJ2SelectedAccount()
  const [step, setStep] = useState('file')          // file | columns | check | nothing
  const [file, setFile] = useState(null)
  const [read, setRead] = useState(null)            // what the server made of the file
  const [source, setSource] = useState(null)        // an unrecognized file: its headers and first rows
  const [columns, setColumns] = useState({})
  const [asked, setAsked] = useState(false)
  const [chosen, setChosen] = useState(null)        // the account, when another was picked here
  const [already, setAlready] = useState(0)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const box = useRef(null)
  const into = chosen || accountId || accountForNew('share', accounts)?.id || null      // a file holds finished share trades

  const show = (data) => {
    const known = data.duplicates || 0
    setRead(data)
    setAlready(known)
    setStep(data.trades.length > known ? 'check' : 'nothing')
  }

  const choose = async (next) => {
    if (!next) return
    setProblem('')
    if (next.size > MAX_BYTES) { setProblem('Nothing was imported. This file is larger than 10 MB: split it into smaller ones.'); return }
    setFile(next)
    setBusy(true)
    let failed = null
    try {
      const form = new FormData()
      form.append('file', next)
      const data = await ask('/api/j2/trades/import/preview', form)
      if (data.format === 'unknown') {
        setSource({ headers: data.headers, rows: data.raw_rows })
        setColumns(guessColumns(data.headers))
        setAsked(false)
        setStep('columns')
      } else show(data)
    } catch (e) {
      console.error('Failed to preview CSV import:', e)
      failed = { reason: sizeReason(e), notCsv: e?.notCsv === true }
    }
    if (failed) setProblem(failedWords(failed.reason, 'Nothing was imported.', failed.notCsv ? NOT_CSV : 'The file could not be read. Try again.'))
    setBusy(false)
  }

  const readColumns = async () => {
    const missing = columnsMissing(columns)
    setAsked(true)
    if (missing.length) {
      setProblem(missing.length > 3 ? `${missing.length} columns are still to be chosen.` : `Choose a column for ${listed(missing.map((x) => x.label))}.`)
      box.current?.querySelector(`[data-column="${missing[0].key}"] button`)?.focus()
      return
    }
    setProblem('')
    setBusy(true)
    let failed = null
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('mapping', JSON.stringify(Object.fromEntries(Object.entries(columns).filter(([, column]) => column))))
      show(await ask('/api/j2/trades/import/preview-mapped', form))
    } catch (e) {
      console.error('Failed to preview mapped CSV import:', e)
      failed = { reason: sizeReason(e) }
    }
    if (failed) setProblem(failedWords(failed.reason, 'Nothing was imported.', 'The file could not be read with these columns. Try again.'))
    setBusy(false)
  }

  const add = async () => {
    if (read.trades.length > MAX_TRADES) { setProblem(`Nothing was added. Up to ${MAX_TRADES.toLocaleString('en-US')} trades can be added at once: split the file into smaller ones.`); return }
    setProblem('')
    setBusy(true)
    let failed = null
    let data = null
    try {
      const res = await fetch('/api/j2/trades/import/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ trades: read.trades, accountId: into }),
      })
      if (!res.ok) throw await refusalOf(res)
      data = await res.json()
    } catch (e) {
      console.error('Failed to import trades:', e)
      failed = { reason: sizeReason(e) }
    }
    setBusy(false)
    if (failed) { setProblem(failedWords(failed.reason, 'Nothing was added.', 'The trades could not be saved. Try again.')); return }
    if (PRESET_FORMATS.has(read.format)) {
      fetch('/api/j2/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ event: 'import_preset_used', props: { format: read.format } }),
      }).catch(() => {})
    }
    if (data.imported === 0) { setAlready(data.skipped || read.trades.length); setStep('nothing'); return }
    onConfirmed?.(data.imported, data.skipped || 0)
    onClose?.()
  }

  const restart = () => { setProblem(''); setRead(null); setSource(null); setFile(null); setStep('file') }
  // A file read by the member's own columns: they can be changed. Not when its trades are here already.
  const back = read?.format === 'mapped' && source && (step === 'check' || !read.trades.length) ? () => { setProblem(''); setStep('columns') } : null
  const rows = badRows(read?.errors)
  const fresh = read ? read.trades.length - already : 0
  const from = read && formatName(read.format)

  const another = <PlainButton disabled={busy} onClick={restart}>Another file</PlainButton>
  const aside = step === 'columns' ? another : step === 'check' ? (back ? <PlainButton disabled={busy} onClick={back}>Change the columns</PlainButton> : another) : null
  const foot = {
    file: <CancelButton onClick={onClose} />,
    columns: <><CancelButton onClick={onClose} /><MainButton disabled={busy} onClick={readColumns}>{busy ? 'Reading…' : 'Continue'}</MainButton></>,
    check: <><CancelButton onClick={onClose} disabled={busy} /><MainButton disabled={busy} onClick={add}>{busy ? 'Importing…' : `Import ${plural(fresh, 'trade')}`}</MainButton></>,
    nothing: <><CancelButton onClick={onClose}>Close</CancelButton><MainButton onClick={back || restart}>{back ? 'Change the columns' : 'Choose another file'}</MainButton></>,
  }[step]

  return (
    <FormWindow title="Import trades from a CSV file" onClose={onClose} width={640} problem={problem} aside={aside} foot={foot}
      bodyClassName={s.sheet} dismissOnBackdrop={step === 'file' && !busy}>
      <div ref={box} className={s.step} data-step={step}>
        {step === 'file' && (
          <>
            <FilePicker busy={busy} name={file?.name} onFile={choose} />
            <section className={s.known} aria-labelledby="import-known">
              <h3 id="import-known">Recognized by itself</h3>
              <dl>{KNOWN.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>
              <p className={f.facts}>Any other file works too: you say which column is which.</p>
            </section>
            <div className={s.templates}>
              <span>Or fill in a template</span>
              <button type="button" onClick={downloadPreMatchedTemplate}><UIcon name="download" size={14} gold={false} />One row per trade</button>
              <button type="button" onClick={downloadRawExecutionsTemplate}><UIcon name="download" size={14} gold={false} />One row per fill</button>
            </div>
          </>
        )}

        {step === 'columns' && source && (
          <>
            <p className={s.lead}>Say which column of <strong>{file?.name}</strong> is which.</p>
            <CsvColumnMapper headers={source.headers} rawRows={source.rows} columns={columns} asked={asked}
              onChange={(key, column) => { setProblem(''); setColumns((now) => ({ ...now, [key]: column })) }} />
          </>
        )}

        {step === 'check' && read && (
          <>
            <p className={s.lead}><strong>{plural(fresh, 'trade')}</strong> from {file?.name}{from && `, read as a ${from} file`}</p>
            {(already > 0 || read.warnings?.length > 0) && (
              <ul className={s.notes}>
                {already > 0 && <li>{plural(already, 'more trade is', 'more trades are')} in your Journal already and {already === 1 ? 'stays' : 'stay'} out.</li>}
                {read.warnings?.map((w) => <li key={w}>{asSentence(w)}</li>)}
              </ul>
            )}
            {rows.length > 0 && <SkippedRows rows={rows} />}
            {accounts?.length > 1 && <ChoiceField label="Add them to" value={into} onChange={setChosen} options={accounts.map((a) => ({ value: a.id, label: a.name }))} />}
            <Trades trades={read.trades} />
          </>
        )}

        {step === 'nothing' && read && (
          <div role="status" className={s.nothing} data-alone={rows.length ? undefined : ''}>
            <p className={s.lead}><strong>Nothing was imported</strong></p>
            <p className={s.why}>{whyNothing({ trades: read.trades.length, bad: rows.length, already })}</p>
            {rows.length > 0 && (read.trades.length ? <SkippedRows rows={rows} /> : <BadRows rows={rows} />)}
          </div>
        )}
      </div>
    </FormWindow>
  )
}
