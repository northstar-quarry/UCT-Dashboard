/**
 * The accounts side by side: a figure to a row, an account to a column. Where they do not fit, the table scrolls inside its card
 * and the names of the figures stay in place.
 */
import { colorHex } from '../../lib/accountColors'
import { money, moneySigned, percent } from '../../../../lib/journal-2-0'
import { EXPECTANCY } from '../analytics/partWords'
import s from './ComparisonGrid.module.css'

const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : undefined)
// Averages of no trades at all are not zero: there are none.
const none = (a) => !a.tradeCount

export default function ComparisonGrid({ accounts = [], isLoading }) {
  if (accounts.length === 0) return <p className={s.none}>{isLoading ? 'Loading…' : 'No accounts to compare yet.'}</p>
  return (
    <div className={s.scroll} tabIndex={0} role="region" aria-label="Accounts side by side">
      <table className={s.table}>
        <thead>
          <tr>
            <td />
            {accounts.map((a) => <th key={a.id} scope="col"><span className={s.account} title={a.name}><i style={{ background: colorHex(a.color) }} />{a.name}</span></th>)}
          </tr>
        </thead>
        <tbody>
          <Row name="Balance" accounts={accounts} of={(a) => <b data-private>{money(a.currentBalance)}</b>} />
          <Row name="Return" accounts={accounts} of={(a) => <span data-tone={tone(a.totalReturn)}>{percent(a.totalReturn, { signed: true })}</span>} />
          <Row name="Net P&L" accounts={accounts} of={(a) => <span data-private data-tone={tone(a.totalPnl)}>{moneySigned(a.totalPnl)}</span>} />
          <Row name="Trades" accounts={accounts} of={(a) => a.tradeCount} />
          <Row name="Win rate" accounts={accounts} of={(a) => percent(a.winRate, { dp: 1 })} />
          {/* wins and no loss at all: the factor has no end; nothing won either (no trades, or all at the entry price): there is none */}
          <Row name="Profit factor" accounts={accounts} of={(a) => (a.profitFactor != null ? a.profitFactor.toFixed(2) : a.avgWin > 0 ? '∞' : '—')} />
          <Row name="Average win" accounts={accounts} of={(a) => (none(a) ? '—' : <span data-private data-tone={tone(a.avgWin)}>{moneySigned(a.avgWin)}</span>)} />
          <Row name="Average loss" accounts={accounts} of={(a) => (none(a) ? '—' : <span data-private data-tone={tone(a.avgLoss)}>{money(a.avgLoss)}</span>)} />
          <Row name="Expectancy" title={EXPECTANCY} accounts={accounts} of={(a) => (none(a) ? '—' : <span data-private data-tone={tone(a.expectancy)}>{moneySigned(a.expectancy)}</span>)} />
          <Row name="Max drawdown" title="The largest fall from a high" accounts={accounts} of={(a) => (
            <><span data-private data-tone={tone(a.maxDrawdown)}>{money(a.maxDrawdown)}</span>{a.maxDrawdownPct < 0 && <small>{percent(a.maxDrawdownPct, { dp: 1 })}</small>}</>
          )} />
        </tbody>
      </table>
    </div>
  )
}

function Row({ name, title, accounts, of }) {
  return (
    <tr>
      <th scope="row" title={title}>{name}</th>
      {accounts.map((a) => <td key={a.id}>{of(a)}</td>)}
    </tr>
  )
}
