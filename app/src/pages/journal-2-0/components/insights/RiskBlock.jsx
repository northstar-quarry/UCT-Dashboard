/**
 * Risk: the drawdown, the streaks, what a trade returns in R and how the results in R are spread (the `risk` part of
 * GET /api/j2/analytics; nothing is fetched here).
 *
 *   - Under 10 decided trades the server sends no figures, and this says so in one line.
 *   - The sentence about losing streaks comes first in words: five losses in a row are normal at most win rates.
 *   - A trade without an R (a share trade without a stop, an option trade without a limit to its loss) is counted out loud,
 *     never dropped in silence. `from`: where each R came from (`rSources`).
 */
import { useMemo } from 'react'
import { money } from '../../../../lib/journal-2-0'
import Chart from '../analytics/Chart'
import { barsOption, tipLines, useKit } from '../analytics/charts'
import { plural, rateText, rText } from '../analytics/partWords'
import { Figure, Figures, Nothing, Part } from '../analytics/parts'
import s from '../analytics/parts.module.css'

const MIN_DECIDED = 10
const run = (n, one, many) => (n ? plural(n, one, many) : 'None yet')
const below = (v) => (v > 0 ? -v : 0)
// The server names a range "-2..-1", "< -3" or "> 3".
const rangeWord = (bin) => bin.replace('..', ' to ').replace(/(-?\d+)/g, '$1R')
// Where a range ends and the next one begins: "-3R" after "< -3", "-2R" after "-3..-2".
const endOf = (bin) => `${bin.replace(/^.*(<|\.\.)\s*/, '')}R`
const aYear = (v) => (v == null || !Number.isFinite(v) ? null : v >= 1 ? `about ${plural(Math.round(v), 'time')} a year` : 'less than once a year')

export default function RiskBlock({ risk, from }) {
  const { trueR = 0, maxRisk = 0 } = from || {}
  const kit = useKit()
  const { ink } = kit
  const rHistogram = risk?.rHistogram
  const hist = useMemo(() => {
    const rows = (rHistogram || []).map((b) => ({ name: rangeWord(b.bin), value: b.count, ink: /^(<|-)/.test(b.bin) ? ink.down : ink.up }))
    return barsOption(kit, rows, { axis: 'count', borders: ['', ...(rHistogram || []).slice(0, -1).map((b) => endOf(b.bin))], tip: (r) => tipLines(r.name, plural(r.value, 'trade')) })
  }, [rHistogram, kit, ink])

  const { coverageReady, decisiveCount = 0, noRCount = 0, expectancyR } = risk || {}
  if (!coverageReady) {
    return (
      <Part title="Risk">
        <Nothing>{`Drawdown, streaks and results in R show from ${MIN_DECIDED} wins and losses on. You have ${decisiveCount}.`}</Nothing>
      </Part>
    )
  }

  const { winRate, k, perYear } = risk.lossStreakOdds || {}
  const { longestWin, longestLoss, current } = risk.streaks || {}
  const { maxDrawdownDollar, currentDrawdownDollar } = risk.drawdown || {}
  const often = aYear(perYear)
  return (
    <>
      <Part title="Risk">
        <Figures>
          <Figure label="Max drawdown" value={money(below(maxDrawdownDollar))} sign={below(maxDrawdownDollar)} money lead />
          <Figure label="Drawdown now" value={money(below(currentDrawdownDollar))} sign={below(currentDrawdownDollar)} money />
          <Figure label="Expectancy" value={rText(expectancyR)} sign={expectancyR} note="a trade" />
          <Figure label="Win rate" value={rateText(winRate, decisiveCount, Math.round(winRate * decisiveCount))} />
          <Figure label="Longest winning streak" value={run(longestWin, 'win')} />
          <Figure label="Longest losing streak" value={run(longestLoss, 'loss', 'losses')} />
          <Figure label="Now" value={current?.length ? (current.type === 'win' ? run(current.length, 'win') : run(current.length, 'loss', 'losses')) : '—'} note={current?.length > 1 ? 'in a row' : null} />
        </Figures>
        {winRate != null && k != null && often && (
          <p className={s.foot}>At a {Math.round(winRate * 100)}% win rate, {k} losses in a row come {often}. That is chance, not a broken plan.</p>
        )}
      </Part>
      {rHistogram?.length > 0 && (
        <Part
          title="Results in R"
          help={<><p>R is the result of a trade against what you risked on it: 2R made twice the risk, -1R lost all of it.</p>{trueR > 0 && <p>{plural(trueR, 'trade')} from your broker came without a stop. For {trueR === 1 ? 'it' : 'them'}, R is the result against the trade&rsquo;s own worst moment.</p>}{maxRisk > 0 && <p>The R of an option trade is its result against the most it could lose.</p>}</>}
          hint={noRCount > 0 ? `${plural(noRCount, 'trade')} without an R ${noRCount === 1 ? 'is' : 'are'} not in it` : null}
        >
          <Chart option={hist} height={220} label="Number of trades by result in R" />
        </Part>
      )}
    </>
  )
}
