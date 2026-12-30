/**
 * Accounts: the member's trading accounts in one list (choose, rename, delete), how their brokers are doing, the goals of the
 * chosen account and, from two accounts on, the accounts side by side. The Accounts page, and the Accounts card of a board
 * (whose title row carries the name).
 */
import { useContext, useRef, useState } from 'react'
import useJ2Accounts from '../hooks/useJ2Accounts'
import useJ2AccountComparison from '../hooks/useJ2AccountComparison'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import ComparisonGrid from '../components/accounts/ComparisonGrid'
// Bytes headroom: the Delete Account dialog loads on its first open, through its chunk door, never
// with the page. Same props, same confirmation, same requests (the dialog's own). ⛔ Never a static
// import of DeleteAccountModal (rail: components/notebook/RefusedCopyOffer.lazy.test.js).
import DeleteAccountModal from '../components/accounts/DeleteAccountModalDoor'
import OutOfCard from '../components/OutOfCard'
import GoalProgress from '../components/accounts/GoalProgress'
import Milestones from '../components/accounts/Milestones'
import SyncTrustCenter from '../components/trust/SyncTrustCenter'
import { Help } from '../components/analytics/parts'
import MenuButton from '../board/MenuButton'
import { colorHex } from '../lib/accountColors'
import { BoardPartContext } from '../lib/tabHotkey'
import { money, percent } from '../../../lib/journal-2-0'
import UIcon from '../../../components/ui/UIcon'
import LoadFailed from '../components/LoadFailed'
import p from '../components/pageParts.module.css'
import s from './AccountsTab.module.css'

const HOW = (
  <>
    <p>Make an account for each broker, strategy or book you want to follow on its own. Its name and color follow it everywhere.</p>
    <p>Switch accounts here or with the account button at the top of the Journal. Every board follows the one you choose; All accounts adds them together.</p>
    <p>New trades and positions go to the account you have chosen. Switch first, then log.</p>
    <p>Each account has its own size, stop, risk rules and setups: choose one, then open Account settings in the “…” menu at the top.</p>
  </>
)

export default function AccountsTab({ onNewAccount }) {
  const onBoard = useContext(BoardPartContext)
  const { accounts, isLoading, error, failed, refresh } = useJ2Accounts()
  const { accounts: comparison, isLoading: cmpLoading, error: cmpError, failed: cmpFailed, refresh: refreshComparison } = useJ2AccountComparison()
  const { accountId, account, setAccount } = useJ2SelectedAccount()
  const [deleteTarget, setDeleteTarget] = useState(null)

  const figures = new Map(comparison.map((c) => [c.id, c]))
  const chosen = figures.get(accountId)

  return (
    <>
      <div className={s.wrap} data-board={onBoard || undefined}>
        {!onBoard && (
          <div className={s.head}>
            <h2 className={s.title}>Accounts</h2>
            <Help about="accounts">{HOW}</Help>
            <button type="button" className={s.main} onClick={onNewAccount}><UIcon name="plus" size={14} gold={false} />New account</button>
          </div>
        )}

        <LoadFailed what="your accounts" error={error} onRetry={refresh} stale={!failed} />
        {/* A list that did not load is not an empty list: its card waits for a good read. */}
        {!failed && (
          <section className={s.card} aria-label="Your accounts">
            {isLoading && accounts.length === 0 ? <p className={p.quiet}>Loading…</p> : (
              <ul className={s.rows}>
                {accounts.map((a) => (
                  <AccountRow key={a.id} account={a} others={accounts} figures={figures.get(a.id)} chosen={a.id === accountId}
                    onChoose={() => setAccount(a.id)} onDelete={() => setDeleteTarget(a)} onRenamed={() => { refresh(); refreshComparison?.() }} />
                ))}
              </ul>
            )}
            <LoadFailed compact what="the balances and results of your accounts" error={cmpError} onRetry={refreshComparison} stale={!cmpFailed} />
            {onBoard && (
              <div className={s.foot}>
                <button type="button" className={p.btn} onClick={onNewAccount}><UIcon name="plus" size={13} gold={false} />New account</button>
                <Help about="accounts">{HOW}</Help>
              </div>
            )}
          </section>
        )}

        <div className={s.card}><SyncTrustCenter everywhere onSynced={() => { refresh(); refreshComparison?.() }} /></div>

        {accounts.length > 0 && (
          <section className={s.card} aria-label="Goals and milestones">
            <h3 className={s.name}>Goals{account && accounts.length > 1 ? <span>{account.name}</span> : null}</h3>
            <GoalProgress bare account={accountId != null ? account : null}>
              {chosen && <Milestones totalReturn={chosen.totalReturn} />}
            </GoalProgress>
          </section>
        )}

        {/* One account has nothing to be compared with. */}
        {!cmpFailed && comparison.length > 1 && (
          <section className={s.card} aria-label="Accounts side by side">
            <h3 className={s.name}>Side by side</h3>
            <ComparisonGrid accounts={comparison} isLoading={cmpLoading} />
          </section>
        )}
      </div>

      {/* ⛔ "Delete account" in a row's menu only ASKS: it opens the same window as the account button's menu, which names the account
          and sends the DELETE when the member confirms. Rails: AccountsTab.delete.test.jsx, ../memberDeleteConfirmCensus.test.js. */}
      <OutOfCard>
      {deleteTarget && (
        <DeleteAccountModal
          account={deleteTarget}
          allAccounts={accounts}
          onClose={() => { setDeleteTarget(null); refresh() }}
        />
      )}
      </OutOfCard>
    </>
  )
}

/** One account: what it is worth, its return and its trades (one "—" until they are read), whether it is the chosen one (an only
 *  account that is chosen says nothing about it), and its menu. */
function AccountRow({ account, others, figures, chosen, onChoose, onDelete, onRenamed }) {
  const [draft, setDraft] = useState(null)      // the new name while it is typed
  const [wrong, setWrong] = useState('')
  const saving = useRef(false)

  const cancel = () => { setDraft(null); setWrong('') }
  const save = async () => {
    const name = draft.trim()
    if (!name || name === account.name) { cancel(); return }
    if (others.some((a) => a.id !== account.id && a.name === name)) { setWrong('You already have an account with this name.'); return }
    if (saving.current) return
    saving.current = true
    try {
      const res = await fetch(`/api/j2/accounts/${account.id}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      cancel()
      onRenamed()
    } catch (e) {
      console.error('Failed to rename account:', e)
      setWrong("Couldn't rename this account. Try again.")
    } finally {
      saving.current = false
    }
  }

  const back = figures?.totalReturn
  return (
    <li className={s.row}>
      <span className={s.dot} style={{ background: colorHex(account.color) }} aria-hidden="true" />
      <div className={s.who}>
        {draft == null ? <span className={s.accountName}>{account.name}</span> : (
          <input
            className={s.rename} value={draft} autoFocus maxLength={60} aria-label={`Rename ${account.name}`} aria-invalid={wrong ? true : undefined}
            onChange={(e) => { setDraft(e.target.value); setWrong('') }}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') { e.stopPropagation(); cancel() }
            }}
          />
        )}
        {account.broker && draft == null && <span className={s.broker}>{account.broker}</span>}
      </div>
      <div className={s.figures}>
        <span data-private className={s.balance}>{figures ? money(figures.currentBalance) : '—'}</span>
        <span className={s.figure} data-tone={back > 0 ? 'up' : back < 0 ? 'down' : undefined}>{figures && percent(back, { dp: 1, signed: true })}</span>
        <span className={s.figure}>{figures && `${figures.tradeCount} ${figures.tradeCount === 1 ? 'trade' : 'trades'}`}</span>
      </div>
      {(!chosen || others.length > 1) && (
        <button type="button" className={s.choose} aria-pressed={chosen} aria-label={chosen ? `${account.name} is chosen` : `Choose ${account.name}`} onClick={onChoose}>
          {chosen && <UIcon name="check" size={13} gold={false} />}{chosen ? 'Chosen' : 'Choose'}
        </button>
      )}
      <MenuButton
        label={`Options for ${account.name}`} title="Options" className={s.more} testId="account-menu"
        items={[
          { label: 'Rename', icon: 'edit', run: () => { setWrong(''); setDraft(account.name) } },
          { label: 'Delete account', icon: 'trash', danger: true, line: true, run: onDelete },
        ]}
      />
      {wrong && <p className={`${p.wrong} ${s.wrong}`} role="alert">{wrong}</p>}
    </li>
  )
}
