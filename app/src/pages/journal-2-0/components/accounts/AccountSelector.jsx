/**
 * Global Account selector — sits in the J2.0 header.
 * Replaces the legacy "Settings $X" pill.
 *
 * Click → dropdown of accounts (with color dots + balances) +
 * "All accounts" + "+ New account" link.
 *
 * Delete an account: long-press a row on touch, or right-click on desktop.
 * Both open a ContextPopover (bottom-sheet on touch / anchored menu on
 * desktop) with a 44px "Delete account…" item, which opens the
 * DeleteAccountModal confirmation. ⛔ Lane M (top-tier audit round 2): a
 * long-press never deletes. The menu item used to send the DELETE at once
 * (an account with no trades was gone on the second tap, with no question
 * asked); now nothing is sent until the member confirms in the dialog, and an
 * account that still holds trades gets the dialog's move-or-purge choice there.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSWRConfig } from 'swr'
import ContextPopover from '../../../../components/mobile/ContextPopover'
import useLongPress from '../../../../components/mobile/useLongPress'
import UIcon from '../../../../components/ui/UIcon'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2AccountComparison from '../../hooks/useJ2AccountComparison'
import useJ2Accounts from '../../hooks/useJ2Accounts'
import LoadFailed from '../LoadFailed'
import { colorHex } from '../../lib/accountColors'
import { money } from '../../../../lib/journal-2-0'
// Bytes headroom: the Delete Account dialog loads on its first open, through its chunk door, never
// with the page. Same props, same confirmation, same requests (the dialog's own). ⛔ Never a static
// import of DeleteAccountModal (rail: components/notebook/RefusedCopyOffer.lazy.test.js).
import DeleteAccountModal from './DeleteAccountModalDoor'
import styles from './AccountSelector.module.css'

/* One account row in the dropdown. Long-press (touch) / right-click (desktop)
 * both open the row's menu (onRequestDelete), whose "Delete account…" asks first;
 * the title says "for options" because the press opens that menu, never a delete. */
function AccountRow({ acc, active, onSelect, onRequestDelete }) {
  const lp = useLongPress((e) => onRequestDelete(e, acc))
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className={`${styles.item} ${active ? styles.itemActive : ''}`}
      onClick={() => onSelect(acc.id)}
      title="Long-press or right-click for options"
      {...lp}
    >
      <span
        className={styles.dot}
        style={{ background: colorHex(acc.color) }}
        aria-hidden="true"
      />
      <span className={styles.itemName}>{acc.name}</span>
      <span data-private className={styles.itemBalance}>{money(acc.balance)}</span>
    </button>
  )
}

export default function AccountSelector({ onNewAccount }) {
  const { accountId, account, accounts, setAccount } = useJ2SelectedAccount()
  const { accounts: comparison, error: comparisonError, refresh: refreshComparison } = useJ2AccountComparison()
  // Wave 10 F7 (Part A, 5d): the same SWR key useJ2SelectedAccount reads (one request), asked
  // here for its error -- a failed accounts read used to leave the pill reading "—".
  const { error: accountsError, refresh: refreshAccounts } = useJ2Accounts()
  const accountsFailed = !!accountsError && accounts.length === 0
  const { mutate } = useSWRConfig()
  const balanceById = useMemo(() => {
    const m = {}
    for (const c of comparison) m[c.id] = c.currentBalance
    return m
  }, [comparison])
  // Key the startingBalance fallback on PRESENCE, not null: a broker account
  // that's synced-but-pending (INV-1) has a real null currentBalance and must
  // render "—" (money(null)), NOT the $1.00 startingBalance seed. Only fall back
  // when the comparison row hasn't loaded for this id yet.
  // ⛔ Wave 10 F7: a FAILED comparison read is not "not loaded yet" -- falling back to the
  // starting balance there would show a stale number as the current one. Show no number.
  const balanceFor = (a) =>
    (a?.id != null && a.id in balanceById) ? balanceById[a.id]
      : comparisonError ? null : a?.startingBalance
  const [open, setOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const wrapRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => {
      // While the delete popover is open it owns dismissal (it portals outside
      // wrapRef); don't let the dropdown's outside-click steal that click.
      if (contextMenu) return
      if (!wrapRef.current?.contains(e.target)) {
        setOpen(false)
      }
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (contextMenu) setContextMenu(null)
        else setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, contextMenu])

  const handleContextMenu = (e, acc) => {
    e.preventDefault?.()
    e.stopPropagation?.()
    // ContextPopover anchors in viewport coordinates (it clamps to the
    // viewport on desktop and ignores the anchor on touch → bottom-sheet).
    setContextMenu({
      account: acc,
      x: e.clientX ?? 0,
      y: e.clientY ?? 0,
    })
  }

  const isAll = accountId === null

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <button
        type="button"
        className={styles.pill}
        onClick={() => setOpen((x) => !x)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {accountsFailed ? (
          <span className={styles.name}>Accounts didn't load</span>
        ) : isAll ? (
          <>
            <span className={styles.allDot}><UIcon name="globe" size={14} gold={false} /></span>
            <span className={styles.name}>All accounts</span>
          </>
        ) : (
          <>
            <span
              className={styles.dot}
              style={{ background: colorHex(account?.color) }}
              aria-hidden="true"
            />
            <span className={styles.name}>{account?.name || '—'}</span>
            {account && (
              <span data-private className={styles.balance}>
                {comparisonError && !(account.id in balanceById) ? "balance didn't load" : money(balanceFor(account))}
              </span>
            )}
          </>
        )}
        <UIcon name="chevronDown" size={12} gold={false} className={styles.chev} />
      </button>

      {open && (
        <div className={styles.menu} role="listbox">
          <LoadFailed compact failures={[
            { what: 'your accounts', error: accountsError, retry: refreshAccounts },
            { what: 'your current balances', error: comparisonError, retry: refreshComparison },
          ]} />
          {accounts.map((a) => (
            <AccountRow
              key={a.id}
              acc={{ ...a, balance: balanceFor(a) }}
              active={a.id === accountId}
              onSelect={(id) => { setAccount(id); setOpen(false) }}
              onRequestDelete={handleContextMenu}
            />
          ))}
          <div className={styles.sep} />
          <button
            type="button"
            role="option"
            aria-selected={isAll}
            className={`${styles.item} ${isAll ? styles.itemActive : ''}`}
            onClick={() => { setAccount(null); setOpen(false) }}
          >
            <span className={styles.allDot}><UIcon name="globe" size={14} gold={false} /></span>
            <span className={styles.itemName}>All accounts</span>
          </button>
          <div className={styles.sep} />
          <button
            type="button"
            className={styles.item}
            onClick={() => { setOpen(false); onNewAccount?.() }}
          >
            <span className={styles.allDot}><UIcon name="plus" size={14} gold={false} /></span>
            <span className={styles.itemName}>New account</span>
          </button>
        </div>
      )}

      <ContextPopover
        open={!!contextMenu}
        onClose={() => setContextMenu(null)}
        anchor={contextMenu ? { x: contextMenu.x, y: contextMenu.y } : null}
        title={contextMenu?.account?.name}
        items={
          contextMenu
            ? [
                {
                  key: 'delete',
                  label: 'Delete account…',
                  icon: <UIcon name="trash" size={18} />,
                  danger: true,
                  onClick: () => { setDeleteTarget(contextMenu.account); setOpen(false) },
                },
              ]
            : []
        }
      />

      {deleteTarget && (
        <DeleteAccountModal
          account={deleteTarget}
          allAccounts={accounts}
          onClose={() => {
            setDeleteTarget(null)
            mutate('/api/j2/accounts')
            mutate('/api/j2/accounts/comparison')
          }}
        />
      )}
    </div>
  )
}
