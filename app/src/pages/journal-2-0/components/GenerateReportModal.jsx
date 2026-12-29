/**
 * "Generate report": the time, the account and the parts of a report. It opens in a tab of its own, where it is read, printed
 * or saved as a PDF (ReportPage.jsx); what is picked here travels in its address and is not kept.
 */
import { useState } from 'react'
import useJ2Accounts from '../hooks/useJ2Accounts'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import { REPORT_PARTS, REPORT_PERIODS, periodRange } from '../lib/reportParts'
import { CancelButton, ChoiceField, FormField, FormRow, FormWindow, MainButton } from './formParts'
import f from './formParts.module.css'

export default function GenerateReportModal({ onClose }) {
  const { accounts } = useJ2Accounts()
  const { accountId } = useJ2SelectedAccount()
  const [period, setPeriod] = useState('month')
  const [account, setAccount] = useState(accountId || 'all')
  const [left, setLeft] = useState([])        // the parts that were taken out
  const parts = REPORT_PARTS.map(([key]) => key).filter((key) => !left.includes(key))

  const open = () => {
    const { from, to } = periodRange(period)
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    params.set('period', period)
    if (account !== 'all') params.set('account_id', account)
    params.set('sections', parts.join(','))
    window.open(`/journal-2-0/report?${params.toString()}`, '_blank', 'noopener,noreferrer')
    onClose?.()
  }

  return (
    <FormWindow
      title="Generate report" onClose={onClose} width={440}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={!parts.length} onClick={open}>Generate report</MainButton></>}
    >
      <FormRow>
        <ChoiceField label="Period" value={period} onChange={setPeriod} options={REPORT_PERIODS.map(([value, label]) => ({ value, label }))} />
        <ChoiceField label="Account" value={account} onChange={setAccount} options={[{ value: 'all', label: 'All accounts' }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]} />
      </FormRow>
      <FormField label="What is in it" group hint={parts.length ? null : 'Pick at least one.'}>
        <FormRow>
          {REPORT_PARTS.map(([key, name]) => (
            <label key={key} className={f.tick}>
              <input type="checkbox" checked={!left.includes(key)} onChange={(e) => { const on = e.target.checked; setLeft((was) => (on ? was.filter((k) => k !== key) : [...was, key])) }} />
              <span className={f.tickWords}>{name}</span>
            </label>
          ))}
        </FormRow>
      </FormField>
      <p className={f.facts}>It opens in a new tab, ready to print or to save as a PDF.</p>
    </FormWindow>
  )
}
