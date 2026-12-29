// The options widgets: contracts, unusual volume, IV rank and open interest as lists, and one contract up close.
// ⛔ Every one reads the options log of the last close and says which close it is; nothing here is a live quote or places a trade.
import { useMemo, useState } from 'react'
import { fracPct, num, pctNum, signedPct } from '../../../optionsAnalytics/optionsFormat'
import { expiryLabel, strikeLabel } from '../../options/contractLabel'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import css from '../analysis/Analysis.module.css'
import { Say } from '../analysis/Frame'
import PickOne from '../analysis/PickOne'
import { CONTRACTS, INTEREST, IV_RANK, VOLUME } from '../widgetTypes'
import {
  EVERY, FLOORS, HIGH, INTEREST_SORTS, LOW, QUOTES_AT, RANK_SORTS, SETS, SIDES, STOCK, byOf, callShare, contractSort, contractsUrl, count, dayWords, endOf, expiredIn, floorOf, interestRows, interestUrl,
  placeIn, rankFloorOf, quotesOf, rankRows, rankUrl, rulesOf, sideAsked, sortOf, sorted, volumeSort, volumeUrl,
} from './asks'
import OptionFrame from './OptionFrame'
import OptionTable from './OptionTable'
import Rules from './Rules'
import own from './Options.module.css'
import { askedOf, useChoose, useLead, useOptionAnswer, useScope } from './useOptions'

export { default as ContractCard } from './ContractCard'

const EMPTY = []
const plural = (n, one) => `${count(n)} ${n === 1 ? one : `${one}s`}`
const contractWords = r => [expiryLabel(r.expiration), strikeLabel(r.strike)].filter(Boolean).join(' ') // OptionTable says call or put after it
const closeOf = data => `Close of ${dayWords(data.session) || 'the last day'}`
const Choice = ({ label, value, options, onChange }) => <span className={own.choice}><span aria-hidden="true">{label}</span><ChoiceMenu ariaLabel={label} value={value} options={options} onChange={onChange} btnClassName={own.pick} /></span>

// A column of a stock's own count has room for eight digits ("12,345,678" is 83px with the space beside it), of one contract's for seven (75px).
const TOTAL = 84, ONE = 78

const CONTRACT_COLUMNS = [
  { key: 'underlying', label: 'Contract', title: 'Sort by symbol', width: 214, after: contractWords },
  { key: 'dte', label: 'Days', title: 'Days left until it expires', width: 52, cell: r => count(r.dte) },
  { key: 'otm_pct', label: 'Away', title: 'How far the strike is from the stock price. Below zero is in the money', width: 62, spare: 5, cell: r => pctNum(r.otm_pct, 1) },
  { key: 'abs_delta', label: 'Delta', title: 'How much it moves for each dollar the stock does. Sorted without its sign', width: 60, spare: 4, cell: r => num(r.delta, 2) },
  { key: 'iv', label: 'IV', title: 'Implied volatility', width: 64, cell: r => fracPct(r.iv, 0) },
  { key: 'bid', label: 'Bid', width: 60, spare: 1, sort: false, cell: r => num(r.bid) },
  { key: 'ask', label: 'Ask', width: 60, cell: r => num(r.ask) },
  { key: 'spread_pct', label: 'Spread', title: 'Ask minus bid, as a share of the middle', width: 66, spare: 2, cell: r => pctNum(r.spread_pct, 1) },
  { key: 'open_interest', label: 'Open int.', title: 'Open interest: contracts still open', width: ONE, spare: 3, cell: r => count(r.open_interest) },
  { key: 'volume', label: 'Volume', title: 'Contracts traded that day', width: ONE, spare: 2.5, cell: r => count(r.volume) },
]
export function OptionContracts({ color, opts, onOptsChange }) {
  const scope = useScope(CONTRACTS, color, opts), now = rulesOf(opts), sort = contractSort(opts)
  const url = scope.why ? null : contractsUrl(opts, scope.symbols), got = useOptionAnswer(url)
  const picked = useChoose(color), { contract, choose } = picked
  const [said, setSaid] = useState(null)
  useLead(color, scope.of === STOCK ? null : askedOf(url), got.late ? null : got.data?.rows, picked)
  const columns = useMemo(() => CONTRACT_COLUMNS.filter(c => c.key !== 'volume' || got.data?.volume_present), [got.data?.volume_present])
  return (
    <OptionFrame type={CONTRACTS} opts={opts} onOptsChange={onOptsChange} scope={scope} got={got} said={said}
      choices={set => (
        <PickOne label={`Contracts: ${now.own ? 'your own filters' : now.set.label}. Change`} title="Ready-made filters" className={`${css.source} ${own.set}`} find="Find a set of filters" value={now.own ? null : now.set.key}
          groups={[{ key: 'sets', label: 'Start from', items: SETS.map(s => ({ key: s.key, label: s.label })) }]} onPick={key => set({ set: key, rules: undefined, sort: undefined })}>
          <span>{now.own ? 'Your filters' : now.set.label}</span><UIcon name="chevronDown" size={11} gold={false} />
        </PickOne>)}
      controls={set => <Rules now={now} onRules={rules => set({ set: now.set?.key, rules: rules || undefined })} />}
      none={(data, set) => !data.rows.length && <Say text={`No contract at the close of ${dayWords(data.session)} fits all of these filters.`} button={now.own || Object.keys(now.rules).length ? 'Clear the filters' : null} onClick={() => set({ set: now.set?.key, rules: {} })} />}
      foot={data => [`${plural(data.matched, 'contract')}${data.matched > data.shown ? `, the first ${count(data.shown)} here` : ''} · ${quotesOf(data.session)}`, [data.note, QUOTES_AT, data.screen_rule, `Source: ${data.source}.`].filter(Boolean).join(' ')]}>
      {(data, set) => <OptionTable label="Option contracts" columns={columns} rows={data.rows} sort={sort} onSort={s => set({ sort: s })} chosen={contract?.contract} onChoose={choose} onSay={setSaid} />}
    </OptionFrame>
  )
}

// All of them is said only when it is all of them.
const sharePct = v => (v < 1 && v > 0.99 ? '99%' : fracPct(v, 0))
const Split = ({ row }) => {
  const share = callShare(row)
  return share == null ? '—' : <><span className={own.split} aria-hidden="true">{share > 0 && <i data-type="call" style={{ flexGrow: share }} />}{share < 1 && <i data-type="put" style={{ flexGrow: 1 - share }} />}</span><span className={own.splitText}>{share >= 0.5 ? `${sharePct(share)} calls` : `${sharePct(1 - share)} puts`}</span></>
}
const VOLUME_COLUMNS = [
  { key: 'underlying', label: 'Stock', title: 'Sort by symbol', width: 98, least: 88 },
  { key: 'ratio', label: 'Times usual', title: 'That day beside its own average', width: 94, cell: r => `${num(r.ratio, r.ratio < 10 ? 1 : 0)}×` },
  { key: 'volume', label: 'Contracts', width: TOTAL, cell: r => count(r.volume) },
  { key: 'call_share', label: 'Calls and puts', title: 'The share that was calls. Green is calls, red is puts', width: 128, least: 112, wide: true, cell: r => <Split row={r} /> },
  { key: 'average', label: 'Average', title: 'Its own average day', width: TOTAL, spare: 1, cell: r => count(r.average) },
]
export function UnusualVolume({ color, opts, onOptsChange }) {
  const scope = useScope(VOLUME, color, opts), some = scope.of !== EVERY, sort = volumeSort(opts), floor = floorOf(opts)
  const url = scope.why ? null : volumeUrl(opts, scope.symbols), got = useOptionAnswer(url)
  const picked = useChoose(color), { stock, choose } = picked
  const [said, setSaid] = useState(null)
  useLead(color, askedOf(url), got.late ? null : got.data?.ranked, picked)
  return (
    <OptionFrame type={VOLUME} opts={opts} onOptsChange={onOptsChange} scope={scope} got={got} said={said}
      controls={some ? null : set => <Choice label="At least" value={floor} options={FLOORS.map(n => ({ value: n, label: n ? `${count(n)} contracts` : 'Any number' }))} onChange={n => set({ floor: Number(n) })} />}
      none={data => !data.ranked.length && <Say text={data.note || (some ? `None of these stocks had option volume to rank at the close of ${dayWords(data.session)}.` : `No stock traded that many contracts on ${dayWords(data.session)}.`)} />}
      foot={data => [`${plural(data.matched ?? data.ranked_total, 'stock')} · ${closeOf(data)}${data.volume_source === 'flow_tape' ? ' · Large prints only, not every trade' : ''}`, [data.volume_rule, data.fallback_note, data.method, `Source: ${data.source}.`].filter(Boolean).join(' ')]}>
      {(data, set) => <OptionTable label="Unusual options volume" columns={VOLUME_COLUMNS} rows={data.ranked} sort={sort} onSort={s => set({ sort: s })} chosen={stock} onChoose={choose} onSay={setSaid} />}
    </OptionFrame>
  )
}

const Place = ({ row }) => {
  const at = placeIn(row)
  return at == null ? '—' : <span className={own.place}><span>{fracPct(row.low, 0)}</span><span className={own.range} aria-hidden="true"><i style={{ left: `${at * 100}%` }} /></span><span>{fracPct(row.high, 0)}</span></span>
}
const RANK_COLUMNS = [
  { key: 'underlying', label: 'Stock', title: 'Sort by symbol', width: 104, least: 88 },
  { key: 'iv_rank', label: 'IV rank', title: 'Where it stands in its range: 0 is the low, 100 the high', width: 72, least: 68, cell: r => num(r.iv_rank, 0) },
  { key: 'iv', label: 'IV', title: 'Implied volatility near the price, about a month out', width: 62, least: 56, cell: r => fracPct(r.iv, 0) },
  { key: 'place', label: 'Low to high', title: 'Its own lowest and highest, and where it is now', width: 138, least: 130, wide: true, sort: false, cell: r => <Place row={r} /> },
  { key: 'open_interest', label: 'Open int.', title: 'Open interest: contracts still open', width: TOTAL, spare: 1, cell: r => count(r.open_interest) },
]
const rankSort = (opts, listed) => (opts?.sort?.key ? sortOf(opts, RANK_SORTS, 'iv_rank') : { key: 'iv_rank', dir: !listed && endOf(opts) === LOW ? 'asc' : 'desc' })
// The server ranks every stock; a few of them are put in order here, and so is anything the member sorts by.
const rankRowsOf = (data, opts, listed) => {
  if (data?.status !== 'ok') return EMPTY
  const all = rankRows(data, opts, listed)
  return opts?.sort?.key || listed ? sorted(all, rankSort(opts, listed)) : all
}
export function IvRank({ color, opts, onOptsChange }) {
  const scope = useScope(IV_RANK, color, opts), listed = scope.of !== EVERY
  const url = scope.why ? null : rankUrl(opts, scope.symbols), got = useOptionAnswer(url)
  const picked = useChoose(color), { stock, choose } = picked
  const [said, setSaid] = useState(null)
  const sort = rankSort(opts, listed)
  const { data: answer } = got
  const rows = useMemo(() => rankRowsOf(answer, opts, listed), [answer, opts, listed])
  useLead(color, url && `${askedOf(url)} ${endOf(opts)}`, got.late ? null : rows, picked) // the server's answer has both ends
  const columns = useMemo(() => (listed ? RANK_COLUMNS.slice(0, 4) : RANK_COLUMNS), [listed])
  return (
    <OptionFrame type={IV_RANK} opts={opts} onOptsChange={onOptsChange} scope={scope} got={got} said={said}
      controls={listed ? null : set => (
        <>
          <Choice label="Show" value={endOf(opts)} options={[{ value: HIGH, label: 'Highest in their range' }, { value: LOW, label: 'Lowest in their range' }]} onChange={v => set({ end: v === LOW ? LOW : undefined, sort: undefined })} />
          <Choice label="At least" value={rankFloorOf(opts)} options={FLOORS.map(n => ({ value: n, label: n ? `${count(n)} open` : 'Any number' }))} onChange={n => set({ floor: Number(n) })} />
        </>
      )}
      none={() => !rows.length && <Say text={listed ? 'None of these stocks has enough recorded closes to rank yet.' : rankFloorOf(opts) ? 'No stock with that many contracts open has enough recorded closes to rank yet.' : 'No stock has enough recorded closes to rank yet.'} />}
      foot={data => [`${plural(rows.length, 'stock')} · ${closeOf(data)} · Range of ${plural(data.rankable_sessions, 'close')}${!listed && data.list_rule ? ' · Tight quotes only' : ''}`, [!listed && data.list_rule, data.method, `Source: ${data.source}.`].filter(Boolean).join(' ')]}>
      {(_data, set) => <OptionTable label="IV rank" columns={columns} rows={rows} sort={sort} onSort={s => set({ sort: s })} chosen={stock} onChoose={choose} onSay={setSaid} />}
    </OptionFrame>
  )
}

const signed = v => (v == null ? '—' : `${v > 0 ? '+' : ''}${count(v)}`)
const wayOf = v => (v > 0 ? 'up' : v < 0 ? 'down' : undefined)
const CHANGE_COLUMNS = [
  { key: 'change', label: 'Change', title: 'Contracts opened (above zero) or closed since the day before', width: TOTAL, cell: r => signed(r.change), way: r => wayOf(r.change) },
  { key: 'change_pct', label: '%', width: 72, spare: 1, cell: r => (r.isNew ? 'New' : signedPct(r.change_pct, Math.abs(r.change_pct) < 100 ? 1 : 0)) },
  { key: 'oi', label: 'Open int.', title: 'Open interest: contracts still open', width: TOTAL, spare: 2, cell: r => count(r.oi) },
]
const STOCK_CHANGES = [{ key: 'underlying', label: 'Stock', title: 'Sort by symbol', width: 104 }, ...CHANGE_COLUMNS,
  { key: 'call_change', label: 'Calls', title: 'The change in calls', width: TOTAL, sort: false, cell: r => signed(r.call_change), way: r => wayOf(r.call_change) },
  { key: 'put_change', label: 'Puts', title: 'The change in puts', width: TOTAL, sort: false, cell: r => signed(r.put_change), way: r => wayOf(r.put_change) }]
const CONTRACT_CHANGES = [{ key: 'underlying', label: 'Contract', title: 'Sort by symbol', width: 214, after: contractWords }, ...CHANGE_COLUMNS]
const changeSort = opts => (opts?.sort?.key ? sortOf(opts, INTEREST_SORTS, 'change') : null)
const changesOf = (data, opts, one) => {
  if (data?.status !== 'ok') return EMPTY
  const all = interestRows(data, one ? data.symbol : null), sort = changeSort(opts)
  return sort ? sorted(all, sort) : all
}
// Which of the changes are here, and how many are not.
const changesHere = data => {
  const gone = expiredIn(data), some = data.matched > data.rows.length ? `The ${count(data.rows.length)} biggest of ${count(data.matched)}` : ''
  return gone ? `${some ? `${some}, without` : 'Without'} ${count(gone)} that expired · ` : some && `${some} · `
}
export function InterestChange({ color, opts, onOptsChange }) {
  const scope = useScope(INTEREST, color, opts), one = scope.of === STOCK, by = one ? 'contracts' : byOf(opts)
  const url = scope.why ? null : interestUrl(opts, one ? scope.stock : null), got = useOptionAnswer(url)
  const picked = useChoose(color), { stock, contract, choose } = picked
  const [said, setSaid] = useState(null)
  const { data: answer } = got
  const answered = answer?.symbol || null // whose rows these are, which a stock just selected is not yet
  const rows = useMemo(() => changesOf(answer, opts, one), [answer, opts, one])
  useLead(color, one ? null : askedOf(url), got.late ? null : rows, picked)
  return (
    <OptionFrame type={INTEREST} opts={opts} onOptsChange={onOptsChange} scope={scope} got={got} said={said}
      controls={set => <>
        {!one && <Choice label="By" value={by} options={[{ value: 'stocks', label: 'Stock' }, { value: 'contracts', label: 'Contract' }]} onChange={v => set({ by: v === 'contracts' ? v : undefined, sort: undefined })} />}
        <Choice label="Show" value={sideAsked(opts)} options={SIDES.map(([value, label]) => ({ value, label }))} onChange={v => set({ side: v === 'any' ? undefined : v })} />
      </>}
      none={data => !rows.length && <Say text={expiredIn(data) ? `The biggest changes${one ? ` in ${answered || scope.stock}` : ''} were all in contracts that have expired.` : one ? `Open interest in ${answered || scope.stock} did not change by ${dayWords(data.session)}.` : `No change was recorded by ${dayWords(data.session)}.`} />}
      foot={data => [`${changesHere(data)}${dayWords(data.prior_session)} to ${dayWords(data.session)}`, [data.coverage, `Source: ${data.source}.`, 'A change says contracts were opened or closed, not who did it or which way they lean.'].filter(Boolean).join(' ')]}>
      {(_data, set) => <OptionTable label="Open interest change" columns={by === 'contracts' ? CONTRACT_CHANGES : STOCK_CHANGES} rows={rows} sort={changeSort(opts) || { key: 'biggest', dir: 'desc' }} onSort={s => set({ sort: s })} chosen={by === 'contracts' ? contract?.contract : stock} onChoose={choose} onSay={setSaid} />}
    </OptionFrame>
  )
}
