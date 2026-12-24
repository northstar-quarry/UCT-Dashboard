/**
 * Accounts tab — list + Comparison view.
 * Spec §7.3.
 */

import { useContext, useState } from 'react'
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
import BrokerConnectionsCard from '../components/BrokerConnectionsCard'
import { TileCardSkin } from '../../../components/TileCard'
import { colorHex } from '../lib/accountColors'
import { BoardPartContext } from '../lib/tabHotkey'
import { money } from '../../../lib/journal-2-0'
import UIcon from '../../../components/ui/UIcon'
import styles from './AccountsTab.module.css'

export default function AccountsTab({ onNewAccount }) {
  const onBoard = useContext(BoardPartContext)
  const { accounts, isLoading, error, refresh } = useJ2Accounts()
  const { accounts: comparison, isLoading: cmpLoading } = useJ2AccountComparison()
  const { accountId, account, setAccount } = useJ2SelectedAccount()
  const currentComparison = comparison.find((c) => c.id === accountId) || comparison[0]

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [renameId, setRenameId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState(null)

  const saveRename = async (account) => {
    const name = renameValue.trim()
    setRenameId(null)
    if (!name || name === account.name) return
    setRenameError(null)
    const res = await fetch(`/api/j2/accounts/${account.id}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setRenameError(typeof body.detail === 'string' ? body.detail : 'Could not rename the account.')
    }
    refresh()
  }

  const tradeCountByAccount = {}
  const balanceByAccount = {}
  for (const a of comparison) {
    tradeCountByAccount[a.id] = a.tradeCount
    // currentBalance is the resolver's truth: real broker net-liq for broker
    // accounts, startingBalance + realized P&L for manual ones. Mirrors
    // AccountSelector — the static startingBalance seed is NOT the balance.
    balanceByAccount[a.id] = a.currentBalance
  }

  // ⛔ Lane M2: "Del" only ASKS. It opens the Delete Account confirmation (the same dialog the account selector's
  // "Delete account…" opens), which names the account and what goes with it; the dialog sends the DELETE only when
  // the member confirms, and an account that still holds trades turns it into the move-or-purge choice in place.
  // It used to send the DELETE on the click, so an empty account vanished with no question asked.
  // Rails: AccountsTab.delete.test.jsx, ../memberDeleteConfirmCensus.test.js.

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>Trading accounts</h2>
          <p className={styles.subtitle}>
            Manage your trading accounts and compare performance.
          </p>
        </div>
        <button
          type="button"
          className={styles.primary}
          onClick={onNewAccount}
        >
          + New account
        </button>
      </div>

      {error && (
        <div className={styles.errorBanner} role="alert">
          Couldn't load accounts: {String(error.message || error)}
        </div>
      )}
      {renameError && (
        <div className={styles.errorBanner} role="alert">
          {renameError}
        </div>
      )}

      <section className={styles.section}>
        <h3 className={styles.sectionHeader}><UIcon name="user" size={13} gold={false} /> Your accounts</h3>
        {isLoading && accounts.length === 0 ? (
          <p className={styles.hint}>Loading…</p>
        ) : (
          <div className={styles.list}>
            {accounts.map((a) => (
              <div key={a.id} className={styles.row}>
                <span
                  className={styles.dot}
                  style={{ background: colorHex(a.color) }}
                />
                <div className={styles.identity}>
                  {renameId === a.id ? (
                    <input
                      className={styles.renameInput}
                      value={renameValue}
                      autoFocus
                      maxLength={60}
                      aria-label={`Rename ${a.name}`}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => saveRename(a)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') saveRename(a)
                        if (e.key === 'Escape') setRenameId(null)
                      }}
                    />
                  ) : (
                    <span className={styles.name}>
                      {a.name}
                      <button
                        type="button"
                        className={styles.renameBtn}
                        title="Rename account"
                        aria-label={`Rename ${a.name}`}
                        onClick={() => { setRenameId(a.id); setRenameValue(a.name) }}
                      >
                        <UIcon name="edit" size={12} gold={false} />
                      </button>
                    </span>
                  )}
                  {a.broker && (
                    <span className={styles.broker}>{a.broker}</span>
                  )}
                </div>
                <span data-private className={styles.balance}>
                  {/* Presence, not null: a synced-but-pending broker account
                      (INV-1 null balance) renders "—", not the $1 seed. */}
                  {money(a.id in balanceByAccount ? balanceByAccount[a.id] : a.startingBalance)}
                </span>
                <span className={styles.tradeCount}>
                  {tradeCountByAccount[a.id] ?? 0} trades
                </span>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    aria-pressed={a.id === accountId}
                    onClick={() => setAccount(a.id)}
                  >
                    {a.id === accountId ? 'Selected' : 'Select'}
                  </button>
                  <button
                    type="button"
                    className={`${styles.smallBtn} ${styles.danger}`}
                    onClick={() => setDeleteTarget(a)}
                    aria-label={`Delete ${a.name}`}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Brokerage Connection — the canonical broker connect/disconnect + dup
          review home (B6). Self-titled via its own TileCard (UIcon "link" +
          "Brokerage Connections"), so it stands as its own section without a
          redundant stacked header. Self-contained SWR; also rendered in global
          Settings (safe to appear in both). */}
      {/* On a board the brokerage card is one more card of this page: no gold icon, no coloured edge, no second box. */}
      <TileCardSkin.Provider value={onBoard ? 'signature' : 'tile'}><BrokerConnectionsCard /></TileCardSkin.Provider>

      {(accountId != null && account) && (
        <>
          <GoalProgress account={account} />
          {currentComparison && (
            <Milestones totalReturn={currentComparison.totalReturn} />
          )}
        </>
      )}

      <section className={styles.section}>
        <h3 className={styles.sectionHeader}><UIcon name="chart" size={13} gold={false} /> Account comparison</h3>
        <ComparisonGrid accounts={comparison} isLoading={cmpLoading} />
      </section>

      <section className={`${styles.section} ${styles.helpSection}`}>
        <h3 className={styles.sectionHeader}><UIcon name="book" size={13} gold={false} /> How accounts work</h3>
        <ol className={styles.helpList}>
          <li>
            <strong>Create an account</strong> for each broker, strategy or book
            you want to track on its own. Its name and color follow it
            everywhere in the app.
          </li>
          <li>
            <strong>Switch accounts</strong> with the account button at the top
            of the Journal. Every board follows the one you choose.
            All Accounts adds them together.
          </li>
          <li>
            <strong>New trades and positions</strong> go to the account you have
            chosen. Switch first, then add.
          </li>
          <li>
            <strong>Each account has its own settings</strong>: size, stop style,
            breakeven range and setups. Choose one account, then open
            Account settings in the "..." menu.
          </li>
        </ol>
      </section>

      <OutOfCard>
      {deleteTarget && (
        <DeleteAccountModal
          account={deleteTarget}
          allAccounts={accounts}
          onClose={() => { setDeleteTarget(null); refresh() }}
        />
      )}
      </OutOfCard>
    </div>
  )
}
