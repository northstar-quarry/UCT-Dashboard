/**
 * What a member can do with something that is open: change it, close it, delete it. One hook for the open book's table and its list
 * (tabs/OpenPositionsTab.jsx) and for the position's own page (components/position/PositionDetailPage.jsx), so the form, the question
 * before a delete and the message afterwards are the same wherever it is done. The menu that calls these is lib/positionChoices.js.
 *
 *   edit(position) · close(position) · remove(position, el) · closeOption(strategy) · removeOption(strategy, el) · say(words, tone)
 *   `forms`: the open window and the message, for the caller to draw (on a board outside the card: components/OutOfCard.jsx).
 *
 * One window at a time, so one state says which. ⛔ F7 Part C: a delete takes away the row the keyboard was in. The rows around it are
 * noted when the question is asked, from `el` (the row's own button), by the `data-row-key` they carry and in the order they stand on
 * the screen. After the delete the keyboard goes to the next one, else the one before, else the page's name or the list itself
 * (`data-rows-of-book`, which can take it).
 */
import { useCallback, useMemo, useState } from 'react'
import { useSWRConfig } from 'swr'
import { money, moneySigned, priceNow, shares as fmtShares } from '../../../lib/journal-2-0'
import { hideIfPrivate } from '../../../lib/privacyMode'
import { invalidateJournal } from '../lib/invalidateJournal'
import { firstFocusable, keysInOrder, neighbourFallback, neighbourKeys } from '../lib/focusAfterRemoval'
import { strategyFace } from '../lib/optionCalcs'
import { isFractional } from '../lib/positionColumns'
import { sendJson } from '../lib/sendJson'
import { netOf } from '../lib/tradeLog'
import ClosePositionModal from '../components/ClosePositionModal'
import CloseOptionStrategyModal from '../components/options/CloseOptionStrategyModal'
import ConfirmModal from '../components/ConfirmModal'
import EditPositionModal from '../components/EditPositionModal'
import Toast from '../components/Toast'

/** Where the keyboard goes once the row that `el` stands in is gone. */
function placeAfter(el, id) {
  const list = el?.closest('[data-rows-of-book]') || null
  const page = el?.ownerDocument
  return neighbourFallback(list, 'data-row-key', neighbourKeys(keysInOrder(list, 'data-row-key'), String(id)), () => firstFocusable(page?.querySelector('h1[data-route-landing]'), list))
}

export default function usePositionActions({ settings, prices, refreshPositions, refreshOptions, onClosed = null, lockBroker = false }) {
  const { mutate } = useSWRConfig()
  const [open, setOpen] = useState(null)     // { form, of, back }
  const [said, setSaid] = useState(null)     // { message, tone }
  const say = useCallback((message, tone = 'info') => setSaid({ message, tone }), [])
  const shut = useCallback(() => setOpen(null), [])
  const acts = useMemo(() => ({
    edit: (of) => setOpen({ form: 'edit', of }),
    close: (of) => setOpen({ form: 'close', of }),
    remove: (of, el) => setOpen({ form: 'remove', of, back: placeAfter(el, of.id) }),
    closeOption: (of) => setOpen({ form: 'closeOption', of }),
    removeOption: (of, el) => setOpen({ form: 'removeOption', of, back: placeAfter(el, of.id) }),
  }), [])

  // Every other view of the book follows a change: the tiles, the balance, the calendar.
  const saved = async (refresh, words) => {
    await refresh?.()
    invalidateJournal(mutate)
    say(words, 'success')
  }
  const change = async (p, patch) => {
    await sendJson(`/api/j2/positions/${p.id}`, 'PUT', patch)
    await saved(refreshPositions, `Saved ${p.symbol}`)
  }
  const closeIt = async (p, payload) => {
    const { trade } = await sendJson(`/api/j2/positions/${p.id}/close`, 'POST', payload)
    await saved(refreshPositions, `Closed ${hideIfPrivate(fmtShares(payload.shares, isFractional(payload)))} ${p.symbol} at ${/* privacy: price */ money(payload.exitPrice)}: ${/* privacy: hidden by hideIfPrivate */ hideIfPrivate(moneySigned(netOf(trade)))}`)
    onClosed?.(trade)
  }
  const closeStrategy = async (o, payload) => {
    await sendJson(`/api/j2/options/${o.id}/close`, 'POST', payload)
    await saved(refreshOptions, `Closed ${strategyFace(o).symbol}`)
    shut()
  }
  const drop = async (url, refresh, name) => {
    try {
      await sendJson(url, 'DELETE')
      await saved(refresh, `Deleted ${name}`)
    } catch (e) {
      console.error('[positions] delete failed', e)
      say(`${name} could not be deleted. Nothing was removed.`, 'error')
    }
  }

  const of = open?.of
  const forms = (
    <>
      {open?.form === 'edit' && <EditPositionModal position={of} settings={settings} locked={lockBroker && of.source === 'broker'} onSave={(patch) => change(of, patch)} onClose={shut} />}
      {open?.form === 'close' && <ClosePositionModal position={of} currentPrice={priceNow(prices?.[of.symbol])} settings={settings} onSave={(payload) => closeIt(of, payload)} onClose={shut} />}
      {open?.form === 'remove' && (
        <ConfirmModal title={`Delete ${of.symbol}?`} confirmLabel="Delete position" fallbackFocus={open.back} onClose={shut}
          onConfirm={() => drop(`/api/j2/positions/${of.id}`, refreshPositions, of.symbol)}
          body={<p>This removes the open {of.side.toLowerCase()} position: <span data-private="short">{fmtShares(of.shares, isFractional(of))}</span> shares at {/* privacy: price */ money(of.entryPrice)}. Trades you already closed from it stay in your journal.</p>} />
      )}
      {open?.form === 'closeOption' && <CloseOptionStrategyModal strategy={of} defaultFeePerContract={settings?.defaultFeePerContract || 0} onSave={(payload) => closeStrategy(of, payload)} onClose={shut} />}
      {open?.form === 'removeOption' && (
        <ConfirmModal title={`Delete ${strategyFace(of).symbol}?`} confirmLabel="Delete strategy" fallbackFocus={open.back} onClose={shut}
          onConfirm={() => drop(`/api/j2/options/${of.id}`, refreshOptions, strategyFace(of).symbol)}
          body="This removes the open option position from your journal. It can’t be undone." />
      )}
      <Toast message={said?.message} tone={said?.tone} onDismiss={() => setSaid(null)} />
    </>
  )
  return { acts, say, forms }
}
