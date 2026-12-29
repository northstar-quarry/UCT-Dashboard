/**
 * New account: its name, colour, broker and starting balance, and whose settings it starts with.
 */
import { useId, useState } from 'react'
import { useSWRConfig } from 'swr'
import useJ2Accounts from '../../hooks/useJ2Accounts'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import { COLOR_KEYS, ACCOUNT_COLORS, nextAvailableColor } from '../../lib/accountColors'
import { CancelButton, ChoiceField, FormField, FormRow, FormWindow, MainButton, NumberField, TextField } from '../formParts'
import w from './AccountWindows.module.css'

export default function NewAccountModal({ onClose }) {
  const formId = useId()
  const { accounts } = useJ2Accounts()
  const { setAccount } = useJ2SelectedAccount()
  const { mutate } = useSWRConfig()

  const [name, setName] = useState('')
  const [color, setColor] = useState(() => nextAvailableColor(accounts.map((a) => a.color)))
  const [broker, setBroker] = useState('')
  const [startingBalance, setStartingBalance] = useState(25_000)
  const [copyFrom, setCopyFrom] = useState(accounts[0]?.id || '')
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not made
  const [saving, setSaving] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    if (!name.trim()) { setWrong({ field: 'name', words: 'Give the account a name.' }); return }
    if (accounts.some((a) => a.name === name.trim())) { setWrong({ field: 'name', words: 'You already have an account with this name.' }); return }
    if (!(Number(startingBalance) > 0)) { setWrong({ field: 'balance', words: 'The starting balance must be more than zero.' }); return }
    setWrong(null)
    setSaving(true)
    try {
      const res = await fetch('/api/j2/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: name.trim(),
          color,
          broker: broker.trim() || null,
          startingBalance: Number(startingBalance),
          copySettingsFrom: copyFrom || null,
        }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      const created = await res.json()
      mutate('/api/j2/accounts')
      mutate('/api/j2/accounts/comparison')
      setAccount(created.id)
      onClose?.()
    } catch (err) {
      console.error('Failed to create account:', err)
      setWrong({ words: "Couldn't create this account. Nothing was added. Try again." })
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormWindow
      title="New account" onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      foot={(
        <>
          <CancelButton onClick={onClose} disabled={saving} />
          <MainButton type="submit" form={formId} disabled={saving}>{saving ? 'Creating…' : 'Create account'}</MainButton>
        </>
      )}
    >
      <form id={formId} className={w.form} onSubmit={submit} noValidate>
        <TextField label="Name" needed value={name} onChange={setName} wrong={wrong?.field === 'name'} placeholder="e.g. Swing trades" maxLength={60} autoFocus autoComplete="off" />
        <FormRow>
          <NumberField label="Starting balance" needed money value={startingBalance} onChange={setStartingBalance} wrong={wrong?.field === 'balance'} />
          <TextField label="Broker" value={broker} onChange={setBroker} placeholder="Optional" autoComplete="off" />
        </FormRow>
        <FormField label="Color" group>
          <div className={w.colors} role="radiogroup" aria-label="Account color">
            {COLOR_KEYS.map((k) => (
              <input
                key={k} type="radio" name={`${formId}-color`} checked={color === k} onChange={() => setColor(k)}
                aria-label={ACCOUNT_COLORS[k].label} title={ACCOUNT_COLORS[k].label} style={{ '--account-color': ACCOUNT_COLORS[k].hex }}
              />
            ))}
          </div>
        </FormField>
        {accounts.length > 0 && (
          <ChoiceField
            label="Copy settings from" value={copyFrom} onChange={setCopyFrom}
            hint="Its stop, risk rules, setups and tags. Sharing starts turned off."
            options={[...accounts.map((a) => ({ value: a.id, label: a.name })), { value: '', label: 'Start with the standard settings' }]}
          />
        )}
      </form>
    </FormWindow>
  )
}
