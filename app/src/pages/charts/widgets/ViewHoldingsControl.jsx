// "View holdings": shown only while the chart is on an ETF or a UCT thematic index ($IDX:), in the symbol menu (▾ after
// the company name) and, on a chart with no integrated header, in the timeframe row. The button only asks: the chart
// widget owns the window it opens (ChartWidget `holdings`), so neither the menu closing nor the chart moving to one of
// the holdings takes the list away.
import useEtfSymbols from '../../../hooks/useEtfSymbols'
import UIcon from '../../../components/ui/UIcon'
import styles from '../ChartsWorkspace.module.css'

export default function ViewHoldingsControl({ sym, open = false, onToggle, row = false }) {
  const { isEtf } = useEtfSymbols()
  const isIndex = typeof sym === 'string' && sym.startsWith('$IDX:')
  if (!isIndex && !isEtf(sym)) return null
  return (
    <button
      type="button"
      data-guide="chart.viewHoldings"
      data-close-menu={row ? '' : undefined}
      className={row ? styles.symActItem : styles.viewHoldingsBtn}
      onClick={() => onToggle?.(sym)}
      title={isIndex ? 'View the stocks in this index' : `View ${String(sym).toUpperCase()} holdings`}
      aria-pressed={open}
    >
      {!row && <UIcon name="library" size={12} gold={false} />}
      {open ? 'Hide holdings' : 'View holdings'}
    </button>
  )
}
