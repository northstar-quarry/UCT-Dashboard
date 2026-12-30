/**
 * The trade page's "…": what a member does WITH a trade, as against what they read on it. Save it to the Notebook, save or
 * copy its picture, share it, choose what the page shows, and delete it. Each was a button of its own in the page's head.
 *
 * The picture holds the member's amounts, so privacy mode holds it back and the menu says why (PrivacyShareNote).
 */
import { useState } from 'react'
import { useFeatureFlag } from '../../featureFlags'
import { renderTradeCardPng } from '../../lib/tradeCardPng'
import { downloadBlob, copyBlobToClipboard } from '../../../../components/chart/chartScreenshot'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import PrivacyShareNote from '../../../../components/a11y/PrivacyShareNote'
import ContextPopover from '../../../../components/mobile/ContextPopover'
import { FloorShareForm, useFloorChat } from '../../../../components/community/ShareToFloor'
import CaptureMenu from '../CaptureMenu'
import DeleteTrade from '../DeleteTrade'
import useCanDelete from '../../hooks/useCanDelete'
import MenuButton from '../../board/MenuButton'
import { tradeChartWindow } from './tradePageModel'

/** Where a small window opened from the menu stands: under the button it came from. */
const under = (el) => {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.bottom + 4 }
}

// `onSaid(sentence)`: the page says it (its toast outlives this menu). `onCustomize`: absent where layouts are switched off.
// `onDeleted()`: the trade is gone, and its page with it.
export default function TradeMoreMenu({ trade, tf, onSaid, onDeleted, onCustomize = null, buttonRef = null, className }) {
  const pictures = useFeatureFlag('tradePng')
  const privacy = usePrivacyOn()
  const chat = useFloorChat()
  const canDelete = useCanDelete(trade)
  const [capture, setCapture] = useState(null)
  const [shareAt, setShareAt] = useState(null)
  const [deleting, setDeleting] = useState(false)

  const savePicture = async () => {
    try {
      downloadBlob(await renderTradeCardPng(trade), `${trade.symbol || 'trade'}-trade.png`)
    } catch {
      onSaid('The picture could not be made.')
    }
  }
  const copyPicture = async () => {
    try {
      const ok = await copyBlobToClipboard(await renderTradeCardPng(trade))
      onSaid(ok ? 'Picture copied.' : 'This browser cannot copy pictures. Use Save picture.')
    } catch {
      onSaid('The picture could not be copied.')
    }
  }

  return (
    <>
      <MenuButton label="More for this trade" menuLabel="This trade" title="More" testId="trade-menu" className={className} buttonRef={buttonRef}
        foot={pictures && privacy ? <PrivacyShareNote /> : null}
        items={[
          trade.symbol && trade.entryDate && {
            label: 'Save to Notebook', icon: 'journal',
            run: (el) => setCapture({ anchor: under(el), capture: { symbol: trade.symbol, tf: tf || 'D', ...tradeChartWindow(trade) } }),
          },
          pictures && !privacy && { label: 'Save picture', icon: 'download', run: savePicture },
          pictures && !privacy && { label: 'Copy picture', icon: 'copy', run: copyPicture },
          chat && { label: 'Share to the Floor', icon: 'community', run: (el) => setShareAt(under(el)) },
          onCustomize && { label: 'Customize this page', icon: 'sliders', line: true, run: onCustomize },
          canDelete && { label: 'Delete trade', icon: 'trash', danger: true, line: true, run: () => setDeleting(true) },
        ].filter(Boolean)} />
      {deleting && <DeleteTrade trade={trade} onGone={onDeleted} onClose={() => setDeleting(false)} />}
      <CaptureMenu
        open={!!capture}
        onClose={() => setCapture(null)}
        anchor={capture?.anchor}
        widgetId="chart"
        capture={capture?.capture || { symbol: trade.symbol }}
        label={trade.symbol}
        // Notebook relation uses the typed DB row id (Wave 3 contract,
        // note_trade_links.py) -- do NOT substitute trade.tradeRef here,
        // that is the separate stable broker/annotation-reference scheme
        // (trade_refs.py, id:/ext: prefixed) used by screenshots/adherence/
        // broker-orphan-reattachment. The trade page is equity-only by
        // construction (fetches /api/j2/trades/{id}), so the type is
        // known by surface, never inferred from a runtime flag.
        tradeRef={trade.id != null ? String(trade.id) : undefined}
        tradeRefType={trade.id != null ? 'equity_trade' : undefined}
        onSent={onSaid}
      />
      <ContextPopover open={!!shareAt} onClose={() => setShareAt(null)} anchor={shareAt} title="Share to the Floor" width={280}>
        <div style={{ padding: '2px 8px 8px' }}>
          <FloorShareForm card={{ kind: 'trade', tradeId: trade.id }} titled={false} onClose={() => setShareAt(null)} />
        </div>
      </ContextPopover>
    </>
  )
}
