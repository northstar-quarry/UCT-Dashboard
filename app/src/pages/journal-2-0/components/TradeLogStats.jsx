// The trades listed under it, added up in one line: those and no others, so a filter changes both. Whole dollars, after fees.
import { moneySigned, rMultiple } from '../../../lib/journal-2-0'
import { tradeTotals } from '../lib/tradeLog'
import { TOO_FEW_BELOW } from '../lib/sampleSize'
import FigureLine, { Beside, Stat } from './FigureLine'
import { NoFigure, Signed } from './pageParts'

const count = (n) => n.toLocaleString('en-US')

export default function TradeLogStats({ trades }) {
  const { trades: n, won, decided, net, averageR, withR } = tradeTotals(trades)
  if (!n) return null
  return (
    <FigureLine>
      <Stat name="Trades" title="Closed trades, shares and options">{count(n)}</Stat>
      {/* under ten there is no percent to go by (lib/sampleSize.js) */}
      <Stat name="Won" title="Break-even trades are not counted here">
        {!decided ? <NoFigure why="None of them was won or lost." /> : decided < TOO_FEW_BELOW ? `${won} of ${decided}` : <>{Math.round((won / decided) * 100)}%<Beside>{count(won)} of {count(decided)}</Beside></>}
      </Stat>
      <Stat name="P&L" title="What they made together, after fees"><Signed n={net}><span data-private>{moneySigned(Math.round(net)).replace(/\.00$/, '')}</span></Signed></Stat>
      <Stat name="Average R" title="What one of them made on average, against what you risked on it">
        {averageR == null ? <NoFigure why="None of them had a stop, so there is nothing to compare them with." /> : <>{rMultiple(averageR)}{withR < n && <Beside>of {count(withR)}</Beside>}</>}
      </Stat>
    </FigureLine>
  )
}
