/**
 * Insights, Exits and risk. How much of each move the member kept (the `exitQuality` part of GET /api/j2/analytics), and
 * the risk part under it (insights/RiskBlock.jsx).
 *
 * The exit figures come from the day's price bars and are worked out at night. Until at least 10 trades and about 90% of
 * them are done the server sends none, and this says how far it is instead of drawing an empty chart; the risk part, which
 * has figures then, comes first. Everything is a share or an R, never invented dollars. The exits are those of share trades
 * (an option trade has no price path of its own); the risk part counts both kinds.
 */
import { useMemo } from 'react'
import { rMultiple } from '../../../../lib/journal-2-0'
import RiskBlock from '../insights/RiskBlock'
import Chart from './Chart'
import { barsOption, lineAxis, tipLines, useKit } from './charts'
import { plural } from './partWords'
import { Figure, Figures, Nothing, Part } from './parts'
import s from './parts.module.css'

const MIN_COMPUTED = 10
const amountR = (v) => (v == null ? '—' : `${Math.abs(v).toFixed(1)}R`)
const WHEN = 'It is worked out at night from the day\'s prices.'

export default function RiskExitsSection({ data, risk, rFrom }) {
  const { eligible = 0, computed = 0, optionsExcluded = 0 } = data?.coverage || {}
  const riskPart = <RiskBlock risk={risk} from={rFrom} />
  if (data?.coverageReady && computed >= MIN_COMPUTED) {
    return (
      <>
        <Exits data={data} eligible={eligible} computed={computed} optionsExcluded={optionsExcluded} />
        {riskPart}
      </>
    )
  }
  return (
    <>
      {riskPart}
      <Part title="How much of the move you kept">
        <Nothing>
          {!eligible
            ? optionsExcluded
              ? `This is measured on share trades, and ${optionsExcluded === 1 ? 'this is an option trade' : 'all of these are option trades'}.`
              : 'No closed share trades yet. Once you close one, this shows how much of the move you kept.'
            : data?.coverageReady
              ? `This needs ${MIN_COMPUTED} trades; ${computed} of ${eligible} are worked out so far. ${WHEN}`
              : `${computed} of ${plural(eligible, optionsExcluded ? 'share trade' : 'trade')} worked out so far. ${WHEN}`}
        </Nothing>
      </Part>
    </>
  )
}

function Exits({ data, eligible, computed, optionsExcluded }) {
  const kit = useKit()
  const { ink } = kit
  const { avgExitEfficiency, efficiencySampleSize, efficiencyExcludedNoFavorable, missedRTotal, avgMissedR, efficiencyBuckets, actualVsPotential } = data

  const kept = useMemo(() => barsOption(kit, (efficiencyBuckets || []).map((b) => ({ name: b.bucket.replace('-', ' to '), value: b.count, ink: ink.text })), {
    axis: 'count', borders: ['0%', ...(efficiencyBuckets || []).map((b) => b.bucket.split('-')[1])], tip: (r) => tipLines(`${r.name} of the move`, plural(r.value, 'trade')),
  }), [efficiencyBuckets, kit, ink])

  const line = useMemo(() => {
    const points = actualVsPotential || []
    const one = (name, key, look) => ({ name, type: 'line', symbol: 'none', data: points.map((d) => d[key]), itemStyle: { color: look.color }, lineStyle: { width: 2, ...look } })
    return {
      ...kit.base,
      tooltip: {
        ...kit.base.tooltip,
        formatter: (p) => { const d = points[p[0].dataIndex]; return tipLines(`After trade ${d.i}`, `Made ${rMultiple(d.actual)}`, `Possible ${rMultiple(d.potential)}`) },
      },
      xAxis: lineAxis(kit, points.map((d) => d.i), (n) => `Trade ${n}`),
      yAxis: { ...kit.count, minInterval: 0, axisLabel: { ...kit.count.axisLabel, formatter: (v) => `${v}R` } },
      series: [one('Made', 'actual', { color: ink.bright }), one('Possible', 'potential', { color: ink.text, type: 'dashed' })],
    }
  }, [actualVsPotential, kit, ink])

  const notes = [
    `From ${computed} of ${plural(eligible, optionsExcluded ? 'closed share trade' : 'closed trade')}.`,
    efficiencyExcludedNoFavorable > 0 && `${plural(efficiencyExcludedNoFavorable, 'trade')} never moved your way and ${efficiencyExcludedNoFavorable === 1 ? 'is' : 'are'} not in the average.`,
    optionsExcluded > 0 && `${plural(optionsExcluded, 'option trade')} ${optionsExcluded === 1 ? 'is' : 'are'} not in it.`,
  ].filter(Boolean).join(' ')
  return (
    <Part title="How much of the move you kept" help={<><p>The best price of each trade is the whole move; this is the part of it you had when you got out. Left on the table is the rest, in R.</p><p>{WHEN}</p></>}>
      <Figures>
        <Figure label="Kept on average" value={`${Math.round(avgExitEfficiency * 100)}%`} lead note={efficiencySampleSize != null ? plural(efficiencySampleSize, 'trade') : null} />
        <Figure label="Left on the table" value={amountR(missedRTotal)} note="in all" />
        <Figure label="Left per trade" value={amountR(avgMissedR)} />
      </Figures>
      <div className={s.under}>
        <div className={s.pair}>
          <Part title="Trades by how much was kept"><Chart option={kept} height={210} label="Number of trades by how much of the move was kept" /></Part>
          <Part title="Made and possible">
            {actualVsPotential?.length > 1
              ? (
                <>
                  <ul className={s.legend}><li><i data-ink="main" />What you made</li><li><i data-ink="quiet" data-dash="" />What was possible</li></ul>
                  <Chart option={line} height={186} label="What you made and what was possible, in R, trade by trade" />
                </>
              )
              : <Nothing>This line starts with two trades that have a stop.</Nothing>}
          </Part>
        </div>
      </div>
      <p className={s.foot}>{notes}</p>
    </Part>
  )
}
