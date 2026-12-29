/**
 * ConnectTokenModal — connecting an app by what the member pastes from it: Roam (graph name and token) or Craft (address and key).
 * The box to tick stands before the request, which carries `consent: true` (the server refuses one without it).
 */
import { useId, useState } from 'react'
import { CancelButton, FormWindow, MainButton, TextField } from '../formParts'
import f from '../formParts.module.css'
import w from '../accounts/AccountWindows.module.css'
import { iAuthorize, oneWay, refused } from './connectorWords'
import c from './connections.module.css'

const FIELDS = {
  roam: [
    { key: 'graphName', label: 'Graph name', placeholder: 'my-graph' },
    { key: 'token', label: 'API token', type: 'password', placeholder: 'roam-graph-token-…', hint: 'In Roam under Settings, Graph, API tokens. A token that can only read is enough.' },
  ],
  craft: [
    { key: 'apiUrl', label: 'API URL', placeholder: 'https://connect.craft.do/…' },
    { key: 'apiKey', label: 'API key', type: 'password', placeholder: 'Paste your key', hint: 'Craft’s key is shown once, when you make the connection there. Copy it then and paste it here.' },
  ],
}

export default function ConnectTokenModal({ provider, providerLabel, connectToken, onClose, onConnected }) {
  const id = useId()
  const [pasted, setPasted] = useState({})
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const fields = FIELDS[provider] || FIELDS.craft
  const ready = agreed && fields.every(({ key }) => pasted[key]?.trim())
  const close = () => { if (!busy) onClose() }

  const submit = async (e) => {
    e.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setProblem('')
    try {
      await connectToken(provider, { ...Object.fromEntries(fields.map(({ key }) => [key, pasted[key].trim()])), consent: true })
      onConnected?.()
      onClose()
    } catch (err) {
      setProblem(err?.status === 400
        ? `${providerLabel} did not accept these. Check both and try again.`
        : refused(err, providerLabel, `${providerLabel} could not be connected. Try again in a few minutes.`))
      setBusy(false)
    }
  }

  return (
    <FormWindow title={`Connect ${providerLabel}`} onClose={close} problem={problem}
      foot={<><CancelButton disabled={busy} onClick={close} /><MainButton type="submit" form={id} disabled={!ready || busy}>{busy ? 'Connecting…' : 'Connect'}</MainButton></>}>
      <form id={id} className={w.form} onSubmit={submit} noValidate>
        {fields.map(({ key, ...field }, i) => (
          <TextField key={key} {...field} value={pasted[key] || ''} autoFocus={i === 0} autoComplete="off" spellCheck={false}
            onChange={(v) => { setProblem(''); setPasted((p) => ({ ...p, [key]: v })) }} />
        ))}
        <p className={c.words}>{oneWay(providerLabel)}</p>
        <label className={f.tick}>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span className={f.tickWords}>{iAuthorize(providerLabel)}</span>
        </label>
      </form>
    </FormWindow>
  )
}
