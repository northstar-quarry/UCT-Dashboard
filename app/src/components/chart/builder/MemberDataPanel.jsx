// app/src/components/chart/builder/MemberDataPanel.jsx
//
// ⭐ H1 / H2 / I1 / I3 (2026-11-29) — "Your data": the member's own data series, any of their indicators reads as
// `sym('MY:<NAME>', close)`. Upload a CSV, paste a public link (a Google Sheet published as CSV, or any public CSV /
// JSON URL UCT then fetches once a day), or push points with a Personal API token. Each series states where its
// history begins, by name, and a failed fetch is named here and on the chart.
//
// ⭐ I4 (2026-11-30) — "Your keys": a member's own API key for a data vendor they subscribe to. Saved here, it is
// encrypted on the server and NEVER sent back (each is shown by its last four characters at most); a link names it and
// the server adds it to that link's requests. The key field is cleared the moment it is sent.
// ⭐ G14 (2026-11-30) — "Your journal": the series every member's own journal, positions and alerts answer, listed
// with their formula (names only, never a value).
//
// Closed by default, and it asks the server for nothing until it is opened.
import { useCallback, useState } from 'react'
import { refreshMemberSeriesCatalog, setMemberSeriesCatalog, MEMBER_SERIES_PATH } from '../engine/memberSeries'
import styles from './MemberDataPanel.module.css'

async function call(fetchImpl, path, method = 'GET', body = undefined) {
  const r = await fetchImpl(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await r.json() } catch { data = null }
  if (!r.ok) throw new Error((data && typeof data.detail === 'string' && data.detail) || `UCT answered ${r.status}.`)
  return data
}

function placedSentence(out) {
  if (!out) return ''
  const bits = [`${out.placed || 0} value${out.placed === 1 ? '' : 's'} placed`]
  if (out.refused) bits.push(`${out.refused} row${out.refused === 1 ? '' : 's'} without a readable date or number left out`)
  if (out.future) bits.push(`${out.future} dated after today refused`)
  if (out.revisionsKept) bits.push(`${out.revisionsKept} revision${out.revisionsKept === 1 ? '' : 's'} of past values kept as first recorded`)
  return `${bits.join('; ')}.`
}

export default function MemberDataPanel({ fetchImpl = (typeof fetch === 'function' ? fetch : null) }) {
  const [open, setOpen] = useState(false)
  const [series, setSeries] = useState(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState('upload')
  const [form, setForm] = useState({ name: '', csv: '', url: '', format: 'csv', dateField: 'date', valueField: '', jsonPath: '', keyName: '' })
  const [ownData, setOwnData] = useState([])
  const [keys, setKeys] = useState(null)
  const [keyForm, setKeyForm] = useState({ name: '', key: '', host: '', placement: 'query', param: 'apikey' })
  const setKey = (k) => (e) => setKeyForm((f) => ({ ...f, [k]: e.target.value }))
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const load = useCallback(async () => {
    try {
      const out = await call(fetchImpl, MEMBER_SERIES_PATH)
      setSeries(out.series || [])
      setOwnData(Array.isArray(out.ownData) ? out.ownData : [])
      setMemberSeriesCatalog(out.series || [])
      const k = await call(fetchImpl, `${MEMBER_SERIES_PATH}/keys`)
      setKeys(Array.isArray(k && k.keys) ? k.keys : [])
    } catch (e) {
      setStatus(e.message)
    }
  }, [fetchImpl])

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && series === null) load()
  }

  const run = async (fn) => {
    setBusy(true)
    setStatus('')
    try {
      const msg = await fn()
      await load()
      refreshMemberSeriesCatalog(fetchImpl)
      setStatus(msg || '')
    } catch (e) {
      setStatus(e.message)
    } finally {
      setBusy(false)
    }
  }

  const readFile = (e) => {
    const file = e.target.files && e.target.files[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) { setStatus('Your file is larger than 2 MB.'); return }
    file.text().then((text) => setForm((f) => ({ ...f, csv: text, name: f.name || file.name.replace(/\.[^.]+$/, '') })))
  }

  const submit = (e) => {
    e.preventDefault()
    if (mode === 'upload') {
      run(async () => placedSentence(await call(fetchImpl, `${MEMBER_SERIES_PATH}/upload`, 'POST',
        { name: form.name, csv: form.csv, dateColumn: form.dateField || null, valueColumn: form.valueField || null })))
    } else {
      run(async () => placedSentence(await call(fetchImpl, `${MEMBER_SERIES_PATH}/link`, 'POST', {
        name: form.name, url: form.url, format: form.format, dateField: form.dateField || null,
        valueField: form.valueField || null, jsonPath: form.jsonPath || null, keyName: form.keyName || null })))
    }
  }

  const saveKey = (e) => {
    e.preventDefault()
    const body = { ...keyForm }
    // the key leaves this form once: cleared before the answer arrives, never kept in state after it is sent
    setKeyForm((f) => ({ ...f, key: '' }))
    run(async () => {
      const out = await call(fetchImpl, `${MEMBER_SERIES_PATH}/keys`, 'POST', body)
      return `Key ${out.key.name} saved for ${out.key.host} (${out.key.masked}).`
    })
  }

  return (
    <section className={styles.panel} aria-labelledby="uct-mydata-head" data-testid="member-data-panel">
      <button type="button" className={styles.head} aria-expanded={open} onClick={toggle} id="uct-mydata-head">
        Your data{series ? ` (${series.length})` : ''}
      </button>
      {open && (
        <div className={styles.body}>
          <p className={styles.note}>
            Bring dated values and read them in any indicator as <code>sym('MY:NAME', close)</code>. Each value is
            used from the day it was public. A link with no date column records its value once a day from today, and
            nothing before today is drawn. A late or failed update is named, never drawn as current.
          </p>
          <ul className={styles.list}>
            {(series || []).map((s) => (
              <li key={s.name} className={styles.row} data-series={s.ticker}>
                <div className={styles.rowTop}>
                  <strong>{s.ticker}</strong>
                  <code className={styles.formula}>{s.formula}</code>
                  {s.kind === 'web' && (
                    <button type="button" className={styles.textBtn} disabled={busy}
                      onClick={() => run(async () => {
                        const out = await call(fetchImpl, `${MEMBER_SERIES_PATH}/${encodeURIComponent(s.name)}/refresh`, 'POST')
                        return out.ok ? placedSentence(out) : `The fetch failed: ${out.error}`
                      })}>Fetch now</button>
                  )}
                  <button type="button" className={styles.textBtn} disabled={busy} aria-label={`Delete ${s.ticker}`}
                    onClick={() => run(async () => { await call(fetchImpl, `${MEMBER_SERIES_PATH}/${encodeURIComponent(s.name)}`, 'DELETE'); return `${s.ticker} deleted.` })}>
                    Delete
                  </button>
                </div>
                <span className={styles.sub}>{s.history}</span>
                {s.keyName && <span className={styles.sub}>Fetched with your saved key {s.keyName}.</span>}
                {s.freshness && s.freshness.nextDue && (
                  <span className={styles.sub}>Newest value {s.lastValueOn}; the next is due by {s.freshness.nextDue}.</span>
                )}
                {s.lastError && (
                  <span className={styles.warn} role="status">The last fetch, on {s.lastErrorOn}, failed: {s.lastError}</span>
                )}
              </li>
            ))}
          </ul>
          <form className={styles.form} onSubmit={submit}>
            <div className={styles.modes} role="radiogroup" aria-label="How to bring it">
              <label><input type="radio" name="mydata-mode" checked={mode === 'upload'} onChange={() => setMode('upload')} /> Upload a CSV</label>
              <label><input type="radio" name="mydata-mode" checked={mode === 'link'} onChange={() => setMode('link')} /> Link a public CSV or JSON</label>
            </div>
            <label className={styles.field}>Name
              <input value={form.name} onChange={set('name')} placeholder="VIX_TERM" maxLength={27} required />
            </label>
            {mode === 'upload' ? (
              <>
                <label className={styles.field}>File
                  <input type="file" accept=".csv,text/csv" onChange={readFile} />
                </label>
                <label className={styles.field}>Or paste CSV
                  <textarea value={form.csv} onChange={set('csv')} rows={3} placeholder={'date,value\n2026-11-02,14.2'} />
                </label>
              </>
            ) : (
              <>
                <label className={styles.field}>Link
                  <input value={form.url} onChange={set('url')} placeholder="https://docs.google.com/spreadsheets/.../pub?output=csv" required />
                </label>
                <label className={styles.field}>Format
                  <select value={form.format} onChange={set('format')}>
                    <option value="csv">CSV</option>
                    <option value="json">JSON</option>
                  </select>
                </label>
                <label className={styles.field}>Your key (optional)
                  <select value={form.keyName} onChange={set('keyName')}>
                    <option value="">None: a public link</option>
                    {(keys || []).map((k) => <option key={k.name} value={k.name}>{k.name} ({k.host})</option>)}
                  </select>
                </label>
                {form.format === 'json' && (
                  <label className={styles.field}>Path to the data (optional)
                    <input value={form.jsonPath} onChange={set('jsonPath')} placeholder="data.rows" />
                  </label>
                )}
              </>
            )}
            <label className={styles.field}>Date column{mode === 'link' ? ' (leave empty for a value with no date)' : ''}
              <input value={form.dateField} onChange={set('dateField')} placeholder="date" />
            </label>
            <label className={styles.field}>Value column
              <input value={form.valueField} onChange={set('valueField')} placeholder="value" />
            </label>
            <button type="submit" className={styles.primary} disabled={busy}>{mode === 'upload' ? 'Upload' : 'Connect'}</button>
          </form>
          <p className={styles.note}>
            To push values from elsewhere, make a Personal API token in Settings and POST
            {' '}<code>{'{"points": [{"date": "2026-11-27", "value": 1.5}]}'}</code> to
            {' '}<code>/api/j2/personal/series/NAME/points</code>.
          </p>
          <h4 className={styles.subhead}>Your keys</h4>
          <p className={styles.note}>
            A key for a data vendor you subscribe to feeds only your own links. It is stored encrypted, used by the
            server for your requests only, and never shown again: at most its last four characters.
          </p>
          <ul className={styles.list} data-testid="member-keys">
            {(keys || []).map((k) => (
              <li key={k.name} className={styles.row} data-key={k.name}>
                <div className={styles.rowTop}>
                  <strong>{k.name}</strong>
                  <span className={styles.sub}>{k.host} · {k.placement === 'header' ? `header ${k.param}` : `?${k.param}=`} {k.masked}</span>
                  <button type="button" className={styles.textBtn} disabled={busy} aria-label={`Delete key ${k.name}`}
                    onClick={() => run(async () => { await call(fetchImpl, `${MEMBER_SERIES_PATH}/keys/${encodeURIComponent(k.name)}`, 'DELETE'); return `Key ${k.name} deleted.` })}>
                    Delete
                  </button>
                </div>
                {!k.readable && <span className={styles.warn} role="status">This key can no longer be read; save it again.</span>}
                {k.usedBy && k.usedBy.length > 0 && <span className={styles.sub}>Used by {k.usedBy.join(', ')}.</span>}
              </li>
            ))}
          </ul>
          <form className={styles.form} onSubmit={saveKey} autoComplete="off">
            <label className={styles.field}>Key name
              <input value={keyForm.name} onChange={setKey('name')} placeholder="FMP" maxLength={24} required />
            </label>
            <label className={styles.field}>Vendor address
              <input value={keyForm.host} onChange={setKey('host')} placeholder="financialmodelingprep.com" required />
            </label>
            <label className={styles.field}>Sent as
              <select value={keyForm.placement} onChange={setKey('placement')}>
                <option value="query">a link parameter</option>
                <option value="header">a request header</option>
              </select>
            </label>
            <label className={styles.field}>{keyForm.placement === 'header' ? 'Header name' : 'Parameter name'}
              <input value={keyForm.param} onChange={setKey('param')} placeholder="apikey" required />
            </label>
            <label className={styles.field}>Key
              <input type="password" value={keyForm.key} onChange={setKey('key')} autoComplete="new-password" required />
            </label>
            <button type="submit" className={styles.primary} disabled={busy}>Save key</button>
          </form>
          {ownData.length > 0 && (
            <>
              <h4 className={styles.subhead}>Your journal</h4>
              <p className={styles.note}>
                Your trades, positions and alerts, read by your own indicators only. Each entry is placed on the day
                you recorded it, never earlier, and an indicator that reads them is never shared or listed.
              </p>
              <ul className={styles.list} data-testid="member-own-data">
                {ownData.map((o) => (
                  <li key={o.ticker} className={styles.row}>
                    <div className={styles.rowTop}><code className={styles.formula}>{o.formula}</code></div>
                    <span className={styles.sub}>{o.words}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {status && <p className={styles.status} role="status">{status}</p>}
        </div>
      )}
    </section>
  )
}
