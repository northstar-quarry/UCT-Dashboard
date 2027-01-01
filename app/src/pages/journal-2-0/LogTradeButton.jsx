/**
 * "Log trade": the one place a trade is added, in the Journal's bar on every page. Its menu is every way in, for what the member said
 * they trade (lib/logChoices.js): an open position, a closed trade, an option strategy, a file from a broker. The cards of a board
 * have no add buttons of their own.
 *
 * What is saved goes to the account the member is looking at; with All accounts, to the first that shows this kind of trade
 * (lib/tradingMode.js), and the form names it. Every number on the page is read again.
 */
import { Suspense, useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import useJ2Settings from './hooks/useJ2Settings'
import useJ2SelectedAccount from './hooks/useJ2SelectedAccount'
import useTradingMode from './hooks/useTradingMode'
import lazyChunk from './lib/lazyChunk'
import MenuButton from './board/MenuButton'
import { logChoices } from './lib/logChoices'
import { invalidateJournal } from './lib/invalidateJournal'
import { accountForNew } from './lib/tradingMode'
import { sendJson } from './lib/sendJson'
import Toast from './components/Toast'
import { WindowGuard } from './components/Guard'
import styles from './JournalLayout.module.css'

// The forms load when one is first opened, not with the Journal (and so the Notebook): ~36 kB off `bytes.notebook_first_open`.
// `lazyChunk`, not `lazyLeaf`: a second fetch failure takes the app's ordinary stale-chunk recovery (one reload).
const AddPositionModal = lazyChunk(() => import('./components/AddPositionModal'))
const AddTradeModal = lazyChunk(() => import('./components/AddTradeModal'))
const LogExtraDialog = lazyChunk(() => import('./components/LogExtraDialog'))

/**
 * buttonClass  the look of the bar it sits in
 * stay         the board the member is on already shows the trade, so logging one does not take them to another
 * openRef      given the function that opens this menu under another button (the first-steps card's "Log a trade": until 2026-12-31 that one
 *              opened the closed-trade form, which asks a member who just bought something for an exit price)
 */
export default function LogTradeButton({ buttonClass = null, stay = false, openRef = null }) {
  const navigate = useNavigate()
  const { mutate } = useSWRConfig()
  const { settings } = useJ2Settings()
  const { mode } = useTradingMode(settings)
  const { accountId, account, accounts } = useJ2SelectedAccount()
  const [form, setForm] = useState(null)      // 'position' | 'trade' | 'strategy' | 'import'
  const [toast, setToast] = useState(null)
  const into = account || accountForNew(form === 'strategy' ? 'option' : 'share', accounts)
  const accountName = into?.name
  const close = useCallback(() => setForm(null), [])
  const said = (message) => setToast({ message, tone: 'success' })

  // The forms close themselves once this resolves, so it only saves. It hands back what was saved: the form writes the thesis note
  // and the checklist under the new row's id (P0-18; Notebook P2a).
  const saveTo = (url, where, words) => async (payload) => {
    const saved = await sendJson(url, 'POST', { ...payload, accountId: payload.accountId || accountId || into?.id || null })
    await invalidateJournal(mutate)
    said(words(saved, payload))
    if (!stay) navigate(where)
    return saved
  }

  return (
    <div className={styles.logTradeWrap}>
      <MenuButton label="Log trade" menuLabel="Log a trade" title="Log a trade" testId="log-menu" openRef={openRef} className={buttonClass || styles.logTradeBtn} icon="plus" size={14} items={logChoices(mode, setForm)}>Log trade</MenuButton>

      <WindowGuard open={form} onClose={close}>{form && settings && (
        <Suspense fallback={null}>
          {form === 'position' ? (
            <AddPositionModal settings={settings} preEntryChecklist accountName={accountName} onClose={close}
              onSave={saveTo('/api/j2/positions', '/journal/trades?seg=open', (_, p) => `Logged ${p.symbol} ${p.side.toLowerCase()} position`)} />
          ) : form === 'trade' ? (
            <AddTradeModal settings={settings} preEntryChecklist accountName={accountName} accountId={accountId} onClose={close}
              onSave={saveTo('/api/j2/trades', '/journal/trades?seg=closed', (saved) => `Logged ${saved.symbol} closed trade`)} />
          ) : (
            <LogExtraDialog kind={form} settings={settings} accountId={accountId || into?.id || null} accountName={accountName} onClose={close} say={said} />
          )}
        </Suspense>
      )}</WindowGuard>
      <Toast message={toast?.message} tone={toast?.tone} onDismiss={() => setToast(null)} />
    </div>
  )
}
