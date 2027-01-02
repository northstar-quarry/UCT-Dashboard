// The Portfolio widget's forms are the Journal's own (add, edit, close, delete), so a position is checked and saved the same way in
// both. Here a broker's position opens with its side, date, shares and entry price locked: those are the broker's.
import { forwardRef, useImperativeHandle, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import AddPositionModal from '../../../journal-2-0/components/AddPositionModal'
import { CancelButton, FormRow, FormWindow, MainButton, NumberField } from '../../../journal-2-0/components/formParts'
import OutOfCard from '../../../journal-2-0/components/OutOfCard'
import usePositionActions from '../../../journal-2-0/hooks/usePositionActions'
import { isBrokerAccount } from '../../../journal-2-0/lib/accountHeadline'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import { priceNow } from '../../../../lib/journal-2-0'
import { PRIVACY_MASK } from '../../../../lib/privacyMode'
import { addedTo, addPatch } from './portfolioModel'
import { sendJson } from '../../../journal-2-0/lib/sendJson'

const read = (url) => fetch(url, { credentials: 'include' }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })

/** What a typed-in account started with: its value is this, plus what closed since and what is open. */
function BalanceForm({ account, onClose, onSaved }) {
  const [value, setValue] = useState(String(account.startingBalance ?? ''))
  const [wrong, setWrong] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (!(Number(value) > 0)) { setWrong('The starting balance must be more than zero.'); return }
    setSaving(true)
    try { await sendJson(`/api/j2/accounts/${account.id}`, 'PUT', { startingBalance: Number(value) }); await onSaved(account.name); onClose() } catch { setWrong('Couldn’t save the balance. Nothing was changed; try again.') } finally { setSaving(false) }
  }
  return (
    <FormWindow title={account.name} note="What this account had before its first trade in the Journal." onClose={onClose} onEdit={() => setWrong('')} problem={wrong}
      foot={<><CancelButton onClick={onClose} disabled={saving} /><MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</MainButton></>}>
      <NumberField label="Starting balance" needed money value={value} onChange={setValue} wrong={!!wrong} />
    </FormWindow>
  )
}

/** Bought more of it: the shares go up and the entry becomes the average. */
function MoreForm({ row, price, onClose, onSaved }) {
  const p = row.raw
  const isPrivate = usePrivacyOn(), count = (v) => (isPrivate ? PRIVACY_MASK : shareCount(v))
  const [shares, setShares] = useState('')
  const [paid, setPaid] = useState(price > 0 ? String(Number(price.toFixed(price < 1 ? 4 : 2))) : '')
  const [wrong, setWrong] = useState(null)
  const [saving, setSaving] = useState(false)
  const next = addedTo(p, shares, paid)
  const save = async () => {
    if (!(Number(shares) > 0)) { setWrong({ field: 'shares', words: 'Enter how many shares you added.' }); return }
    if (!next) { setWrong({ field: 'paid', words: 'Enter the price.' }); return }
    setSaving(true)
    try { await sendJson(`/api/j2/positions/${p.id}`, 'PUT', addPatch(p, next)); await onSaved(p.symbol); onClose() } catch { setWrong({ words: 'Couldn’t add these shares. Nothing was changed; try again.' }) } finally { setSaving(false) }
  }
  return (
    <FormWindow title={`Add to ${p.symbol}`} note={<>You {p.side === 'Short' ? 'are short' : 'hold'} {count(p.shares)} at an average of {paidPrice(p.entryPrice)}.</>} onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      foot={<><CancelButton onClick={onClose} disabled={saving} /><MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Add shares'}</MainButton></>}>
      <FormRow>
        <NumberField label="Shares" needed value={shares} onChange={setShares} wrong={wrong?.field === 'shares'} />
        <NumberField label="Price" needed money value={paid} onChange={setPaid} wrong={wrong?.field === 'paid'} />
      </FormRow>
      <p style={{ margin: 0 }} role="status">{next ? <>New average <b>{paidPrice(next.entryPrice)}</b> on <b>{count(next.shares)}</b> shares.</> : 'Your new average shows here.'}</p>
    </FormWindow>
  )
}
const shareCount = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 4 })
const paidPrice = (v) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 })}`

const PortfolioForms = forwardRef(function PortfolioForms({ data, onAdded }, ref) {
  const { every: accounts, picked, prices, refresh } = data
  const [adding, setAdding] = useState(null)       // the account a new position goes to
  const [balance, setBalance] = useState(null)     // the typed-in account whose starting balance is being set
  const [more, setMore] = useState(null)           // the row shares are being added to
  const [formAccount, setFormAccount] = useState(null)
  // Typed-in positions belong in a typed-in account: a broker account mirrors the broker and counts nothing else.
  const hand = useMemo(() => { const own = accounts.filter((a) => !isBrokerAccount(a)); return own.length ? own : accounts }, [accounts])
  const accountId = adding || formAccount
  const { data: settings } = useSWR(accountId ? `/api/j2/accounts/${accountId}/settings` : null, read, { revalidateOnFocus: false })
  const { acts, say, forms } = usePositionActions({ settings, prices, refreshPositions: refresh, refreshOptions: refresh, lockBroker: true })

  useImperativeHandle(ref, () => {
    const on = (r, share, option) => { setFormAccount(r.accountId); (r.kind === 'option' ? option : share)?.() }
    return {
      say,
      add: () => setAdding((picked.find((a) => hand.includes(a)) || hand[0])?.id || null),
      more: (r) => setMore(r),
      balance: (id) => setBalance(id),
      edit: (r) => on(r, () => acts.edit(r.raw), r.broker ? null : () => acts.closeOption(r.raw)),
      close: (r) => on(r, () => acts.close(r.raw), () => acts.closeOption(r.raw)),
      remove: (r, el) => on(r, () => acts.remove(r.raw, el), () => acts.removeOption(r.raw, el)),
    }
  }, [acts, say, hand, picked])

  const save = async (position) => {
    const made = await sendJson('/api/j2/positions', 'POST', { ...position, accountId: adding })
    await refresh()
    say(`Added ${position.symbol} to ${accounts.find((a) => a.id === adding)?.name || 'your account'}`, 'success')
    onAdded?.(adding)
    return made
  }
  return createPortal(
    <OutOfCard>
      {adding && settings && (
        <AddPositionModal settings={settings} accountName={accounts.find((a) => a.id === adding)?.name} onSave={save} onClose={() => setAdding(null)}
          accountChoice={hand.length > 1 ? { value: adding, options: hand.map((a) => ({ value: a.id, label: a.name })), onChange: setAdding } : null} />
      )}
      {balance && <BalanceForm key={balance} account={accounts.find((a) => a.id === balance)} onClose={() => setBalance(null)} onSaved={async (name) => { await refresh(); say(`Saved ${name}`, 'success') }} />}
      {more && <MoreForm key={more.id} row={more} price={priceNow(prices?.[more.sym])} onClose={() => setMore(null)} onSaved={async (sym) => { await refresh(); say(`Added to ${sym}`, 'success') }} />}
      {forms}
    </OutOfCard>, document.body)
})
export default PortfolioForms
