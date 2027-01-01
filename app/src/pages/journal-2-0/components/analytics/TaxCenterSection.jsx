/**
 * Tax center: the year's closed stock trades as Form 8949 wants them (GET /api/j2/tax-report): gains by term, sales that
 * look like wash sales, and the whole list as a CSV file.
 *
 * The server's disclaimer is shown word for word, and what the report leaves out (trades it could not work out, options)
 * stands beside the totals: a year full of options must never look like a quiet one. Mounted when its row is opened.
 */
import { Fragment, useState } from 'react'
import PrivacyShareNote from '../../../../components/a11y/PrivacyShareNote'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import { downloadBlob } from '../../../../components/chart/chartScreenshot'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import { dateWord, money } from '../../../../lib/journal-2-0'
import Waiting from '../../board/Waiting'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import { fmtSignedDollar, todayET } from '../../lib/calendar'
import { buildTaxCsv } from '../../lib/taxCsv'
import LoadFailed from '../LoadFailed'
import { plural, whole } from './partWords'
import { Figure, Figures, Nothing, Part, StatTable } from './parts'
import s from './parts.module.css'

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const SHOWN = 8
export default function TaxCenterSection() {
  const [thisYear] = useState(() => Number(todayET().slice(0, 4)))
  const [year, setYear] = useState(thisYear)
  const [all, setAll] = useState(false)
  const { accountId } = useJ2SelectedAccount()
  const privacy = usePrivacyOn()   // privacy mode holds a file of the member's amounts back

  const params = new URLSearchParams({ year: String(year) })
  if (accountId) params.set('account_id', accountId)
  const { data, error, isLoading, mutate } = useMobileSWR(`/api/j2/tax-report?${params}`, fetcher, { revalidateOnFocus: false, refreshInterval: 0 })
  const lines = data?.lines || []
  const wash = lines.filter((l) => l.washSale)
  const optionsOut = data?.coverage.optionsExcluded > 0 && `${plural(data.coverage.optionsExcluded, 'closed option trade is', 'closed option trades are')} not in it.`

  return (
    <>
      <Part right={(
        <>
          {lines.length > 0 && !privacy && <button type="button" className={s.quiet} onClick={() => downloadBlob(new Blob([buildTaxCsv(data)], { type: 'text/csv' }), `tax-book-${year}.csv`)}><UIcon name="download" size={14} gold={false} />Download CSV</button>}
          <ChoiceMenu ariaLabel="Tax year" value={year} options={[thisYear, thisYear - 1, thisYear - 2].map((y) => ({ value: y, label: String(y) }))} onChange={(y) => { setYear(Number(y)); setAll(false) }} />
        </>
      )}>
        {error && <LoadFailed what="the tax report" error={error} onRetry={mutate} stale={!!data} />}
        {isLoading && !data && <Waiting kind="strip" n={4} />}
        {data && !data.coverage.eligible && !data.coverage.optionsExcluded && <Nothing>No closed trades in {year}.</Nothing>}
        {data && !data.coverage.eligible && data.coverage.optionsExcluded > 0 && <Nothing>No closed share trades in {year}. {optionsOut}</Nothing>}
        {data?.coverage.eligible > 0 && (
          <>
            <Figures>
              <Figure label="Short-term gain" value={fmtSignedDollar(data.totals.shortTermGain)} sign={data.totals.shortTermGain} money />
              <Figure label="Long-term gain" value={fmtSignedDollar(data.totals.longTermGain)} sign={data.totals.longTermGain} money />
              <Figure label="Losses not allowed" value={money(data.totals.washDisallowedEstimate)} money note="Wash sales, estimate" />
              <Figure label="Fees" value={money(data.totals.feesTotal)} money />
            </Figures>
            <p className={s.foot}>
              {data.coverage.reported} of {plural(data.coverage.eligible, 'closed share trade')} {data.coverage.reported === 1 ? 'is' : 'are'} in it.
              {data.coverage.notComputable > 0 && ` ${plural(data.coverage.notComputable, 'trade has', 'trades have')} no entry or exit price.`}
              {optionsOut && ` ${optionsOut}`}
            </p>
            {lines.length > 0 && privacy && <p className={s.foot}><PrivacyShareNote /></p>}
          </>
        )}
      </Part>
      {wash.length > 0 && (
        <Part title="Losses that look like wash sales" help="You bought the same symbol within 30 days before or after you sold it at a loss, so part of that loss may not count this year.">
          <StatTable
            label="Losses that look like wash sales" rows={all ? wash : wash.slice(0, SHOWN)} keyOf={(l) => `${l.symbol}-${l.sold}-${l.acquired}-${l.gain}`}
            // privacy: how many shares is the size of the trade; the day stays
            noteOf={(l) => <>Bought again: {l.washSale.replacements.map((r, i) => <Fragment key={i}>{i > 0 && ', '}<span data-private>{whole(plural(r.shares, 'share'))}</span>{whole(` on ${dateWord(r.date)}`)}</Fragment>)}</>}
            columns={[
              { key: 'symbol', label: 'Symbol', cell: (l) => l.symbol },
              { key: 'loss', label: 'Loss', main: true, money: true, sign: (l) => l.gain, cell: (l) => fmtSignedDollar(l.gain) },   // privacy: a money column (StatTable)
              { key: 'sold', label: 'Sold', cell: (l) => dateWord(l.sold) },
              { key: 'off', label: 'Not allowed', money: true, cell: (l) => money(l.washSale.disallowedEstimate) },   // privacy: a money column (StatTable)
            ]}
          />
          {wash.length > SHOWN && <button type="button" className={s.quiet} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${wash.length}`}</button>}
        </Part>
      )}
      {data && <p className={s.foot}>{data.disclaimer}</p>}
    </>
  )
}
