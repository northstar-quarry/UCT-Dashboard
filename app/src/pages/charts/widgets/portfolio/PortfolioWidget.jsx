/**
 * Portfolio: the member's accounts on the board. What they are worth, what is open, the P&L calendar, what was bought and sold, and
 * what is at risk, over one account or several. Everything comes from the Journal (usePortfolio.js): a broker fills it in by itself,
 * or positions are typed in. Of a broker's position only the stop, the setup and the notes are the member's to change.
 *
 * The member's choices (tab, accounts, columns, what is hidden) live in this widget's own `opts.pf`, so two of them are independent.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import usePlacedTheme from '../../../../hooks/usePlacedTheme'
import { menuThemeVars } from '../../../../utils/dividerColor'
import { relativeTime } from '../../../../lib/presentation/relativeTime'
import { FooterShotButton } from '../../share/WidgetShotButton'
import { useWidgetShotSource } from '../../share/widgetShotContext'
import { useDockedSettingsState } from '../../density/widgetDock'
import UctCtrlPortal from '../../UctCtrlPortal'
import { useUctHeaderSlotAlways, useUctHeaderScale, useUctRowIsSub, headerScaleFor } from '../../uctHeaderSlot'
import { useLinkedSym, useWorkspace } from '../../WorkspaceContext'
import NhnlSettingsPanel from '../NhnlSettingsPanel'
import { mergeNhnlSettings, nhnlDefaultsForTheme, nhnlWidgetStyleVars } from '../nhnlSettings'
import { isBrokerAccount } from '../../../journal-2-0/lib/accountHeadline'
import { CONNECTIONS } from '../../../journal-2-0/components/trust/brokerWords'
import { COLUMNS, DEFAULT_COLUMNS, GROUPS, TABS, pictureColumns, viewOf } from './portfolioModel'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import CoinGeckoCredit from '../../../../components/attribution/CoinGeckoCredit'
import usePortfolio from './usePortfolio'
import { useSharePortfolioHide } from './portfolioHide'
import PortfolioForms from './PortfolioForms'
import PortfolioMenu, { HideItems, MenuItem } from './PortfolioMenu'
import { Activity, Calendar, Overview, Positions, PositionsPicture, Risk } from './PortfolioViews'
import { writer } from './portfolioText'
import s from './PortfolioWidget.module.css'

const VIEWS = { overview: Overview, positions: Positions, calendar: Calendar, activity: Activity, risk: Risk }
const ALL_COLUMNS = Object.keys(COLUMNS)

export default function PortfolioWidget({ color, opts, onOptsChange }) {
  const { setGroupSym, floatNewWidget } = useWorkspace() || {}
  const linked = useLinkedSym(color)
  const view = useMemo(() => viewOf(opts?.pf), [opts?.pf])
  const set = useCallback((patch) => onOptsChange?.({ ...opts, pf: { ...view, ...patch } }), [opts, view, onOptsChange])
  const data = usePortfolio(view.accounts)
  const { book, accounts, picked, today } = data

  // ── the look: the same settings as the other list widgets ──
  const placedTheme = usePlacedTheme(opts?.placedTheme)
  const settings = useMemo(() => mergeNhnlSettings(opts?.settings || null), [opts?.settings])
  const vars = useMemo(() => {
    const v = nhnlWidgetStyleVars(settings)
    return v['--nh-bg'] ? { ...v, '--pf-solid': settings.bgMode === 'gradient' ? settings.bgGradient?.top || settings.bg : settings.bg } : v
  }, [settings])
  const panelVars = useMemo(() => (vars['--nh-bg'] ? menuThemeVars(vars['--pf-solid']) : null) || null, [vars])
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()
  useUctHeaderScale(headerScaleFor(settings.fontSize, 11))

  const [root, setRoot] = useState(null)
  const [gear, setGear] = useState(null)
  const body = useRef(null), form = useRef(null)
  const [menu, setMenu] = useState(null)             // { name, anchor, row }
  const shut = useCallback(() => setMenu(null), [])
  const openMenu = useCallback((name, anchor, row = null) => setMenu((m) => (m?.anchor === anchor ? null : { name, anchor, row })), [])
  const open = useCallback((sym) => { if (sym && color) setGroupSym?.(color, sym) }, [color, setGroupSym])
  const edit = useCallback((r) => form.current?.edit(r), [])
  const add = useCallback(() => { setMenu(null); form.current?.add() }, [])
  const [month, setMonth] = useState(null)
  const [day, setDay] = useState(null)
  const [find, setFind] = useState('')
  const say = (words, tone) => form.current?.say(words, tone)
  const syncNow = async () => { const { words, bad } = await data.sync(); say(words, bad ? 'error' : 'info') }

  const pickAccount = (id) => {
    const now = picked.map((a) => a.id)
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id]
    if (!next.length) { say('Keep at least one account.'); return }
    set({ accounts: next.length === accounts.length ? null : next })
  }
  const name = !accounts.length ? '' : picked.length === accounts.length && accounts.length > 1 ? 'All accounts' : picked.length === 1 ? picked[0].name : `${picked.length} accounts`
  const tabs = TABS.filter(([k]) => !view.tabsOff.includes(k))
  const empty = !data.loading && !data.failed && !book.rows.length && !book.done.length && !picked.some(isBrokerAccount)

  // ── the shared picture: this tab as it stands, dollars left out unless the member says otherwise ──
  const shot = useRef(null)
  // the app's privacy mode hides the dollars here as well, in the words themselves: a mark drawn over them would show
  // through a board that is kept hidden behind this one
  const isPrivate = usePrivacyOn(), hideUsd = view.hideUsd || isPrivate
  const shareF = useMemo(() => writer({ hideUsd: hideUsd || !view.shareUsd, hidePct: view.hidePct }), [hideUsd, view])
  useSharePortfolioHide(view, set)
  const [shooting, setShooting] = useState(null)     // the width to draw it at
  useWidgetShotSource(async () => {
    flushSync(() => setShooting(`${body.current?.clientWidth || 640}px`))
    const rows = view.tab === 'positions' ? [...shot.current.children] : []
    if (rows.length) { const { imagesReady } = await import('../../share/widgetPicture'); await imagesReady(shot.current) }
    return { ...(rows.length && { kind: 'table', rows, columns: pictureColumns(view, shareF) }), host: shot.current, title: 'Portfolio', note: tabs.find(([k]) => k === view.tab)?.[1], cleanup: () => setShooting(null) }
  }, !empty && !data.loading && !data.failed)

  const View = VIEWS[view.tab]
  const Picture = view.tab === 'positions' ? PositionsPicture : View
  const f = useMemo(() => writer({ hideUsd, hidePct: view.hidePct }), [hideUsd, view])
  const shared = { book, view, set, today, open, menu: openMenu, linked, add, edit, month, setMonth, day, setDay, find, setFind, setBalance: (id) => form.current?.balance(id) }

  const slot = useUctHeaderSlotAlways('row'), sub = useUctRowIsSub()
  const title = (
    <div className={`${s.title} ${slot ? '' : s.titleBar} charts-no-drag`} data-chrome={slot ? undefined : 'subrow'}>
      {!sub && <b>Portfolio</b>}
      {accounts.length > 0 && <button type="button" className={s.pick} aria-haspopup="menu" title="Choose accounts" onClick={(e) => openMenu('accounts', e.currentTarget)}><span>{name}</span><UIcon name="chevronDown" size={12} gold={false} /></button>}
    </div>
  )
  const hidden = view.hideUsd || view.hidePct

  return (
    <div ref={setRoot} className={`${s.root} ${view.tight ? s.tight : ''} ${isPrivate ? s.private : ''}`} style={vars}>
      {settingsOpen && (
        <NhnlSettingsPanel settings={settings} title="Portfolio settings" widgetType="portfolio" gearEl={gear} hostEl={root} themeVars={panelVars}
          upLabel="Up" upHint="profits" downLabel="Down" downHint="losses" showLogos={view.logos} onToggleLogos={(logos) => set({ logos })}
          onChange={(p) => onOptsChange?.({ ...opts, settings: { ...settings, ...p } })} onReset={() => onOptsChange?.({ ...opts, settings: nhnlDefaultsForTheme(placedTheme) })} onClose={() => setSettingsOpen(false)} />
      )}
      {slot ? createPortal(title, slot) : title}
      <UctCtrlPortal>
        <button type="button" className={`${s.ctrl} ${hidden ? s.on : ''}`} aria-haspopup="menu" aria-label="Hide dollars or percentages" title="Hide dollars or percentages" onClick={(e) => openMenu('hide', e.currentTarget)}><UIcon name={hidden ? 'eyeOff' : 'eye'} size={14} gold={false} /></button>
        <button ref={setGear} type="button" className={`${s.ctrl} ${settingsOpen ? s.on : ''}`} data-guide="widget.settings" aria-label="Portfolio settings" title="Portfolio settings" onClick={() => setSettingsOpen((o) => !o)}><UIcon name="gear" size={14} gold={false} /></button>
      </UctCtrlPortal>

      {!empty && (
        <div className={s.tabs} role="tablist" aria-label="Portfolio" data-chrome="subrow">
          {tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view.tab === k} className={view.tab === k ? s.on : ''} onClick={() => { set({ tab: k }); if (body.current) body.current.scrollTop = 0 }}>{label}</button>)}
        </div>
      )}
      <div ref={body} className={s.body} data-rows-of-book="" tabIndex={-1}>
        {data.failed ? <div className={s.empty} role="alert"><h2>Your portfolio could not load</h2><p>Nothing was changed. It tries again by itself.</p><button type="button" className={s.main} onClick={data.refresh}>Try again</button></div>
          : data.loading ? <p className={s.none} role="status">Loading your accounts…</p>
            : empty ? (
              <div className={s.empty}>
                <h2>Track your account here</h2>
                <p>Link your broker and your positions and P&L fill in on their own, or type positions in yourself.</p>
                <Link className={s.main} to={CONNECTIONS}>Link a broker</Link> <button type="button" className={s.second} onClick={add}>Add a position</button>
              </div>
            ) : <View {...shared} f={f} />}
      </div>
      {data.credit && <div className={s.credit}><CoinGeckoCredit source={data.credit} /></div>}
      <div className={s.foot} data-chrome="footer">
        <b>{book.rows.length} position{book.rows.length === 1 ? '' : 's'}</b>
        {data.status && data.status.level >= 2
          ? <Link className={s.warn} to={CONNECTIONS} title={`${data.status.name}: ${data.status.words}`}>· {data.status.words}</Link>
          : <span className={s.when}>· {data.lastSync ? `Synced ${relativeTime(data.lastSync)}` : book.linked ? 'From your broker' : 'Typed in by you'}</span>}
        <FooterShotButton />
        <button type="button" className={s.ctrl} disabled={data.busy} aria-label="Sync now" title="Sync now" onClick={syncNow}><UIcon name="refresh" size={14} gold={false} className={data.busy ? s.spin : undefined} /></button>
        <button type="button" className={s.ctrl} aria-haspopup="menu" aria-label="Portfolio options" title="Portfolio options" onClick={(e) => openMenu('more', e.currentTarget)}><UIcon name="more" size={15} gold={false} /></button>
      </div>

      {shooting && <div className={s.offstage} aria-hidden="true" inert data-pf-offstage=""><div ref={shot} className={s.shot} style={{ width: shooting }}><Picture {...shared} linked={null} f={shareF} /></div></div>}
      <PortfolioForms ref={form} data={data} onAdded={(id) => set({ tab: 'positions', accounts: !view.accounts || view.accounts.includes(id) ? view.accounts : [...view.accounts, id] })} />

      {menu && (
        <PortfolioMenu key={menu.name} anchor={menu.anchor} label={MENU_NAMES[menu.name]} onClose={shut}>
          {menu.name === 'accounts' && <>
            <h4>Accounts</h4>
            {accounts.map((a) => <MenuItem key={a.id} on={picked.some((p) => p.id === a.id)} extra={isBrokerAccount(a) ? 'Broker' : 'Typed in'} onClick={() => pickAccount(a.id)}>{a.name}</MenuItem>)}
            <hr />
            {picked.length < accounts.length && <MenuItem icon="rows" onClick={() => set({ accounts: null })}>Show all accounts</MenuItem>}
            {picked.filter((a) => !isBrokerAccount(a)).map((a) => <MenuItem key={`b${a.id}`} icon="edit" onClick={() => { shut(); form.current?.balance(a.id) }}>Set {a.name} starting balance</MenuItem>)}
            <Link role="menuitem" className={s.item} to={CONNECTIONS} onClick={shut}><UIcon name="link" size={14} gold={false} /><span>{accounts.some(isBrokerAccount) ? 'Link another broker' : 'Link a broker'}</span></Link>
          </>}
          {menu.name === 'hide' && <>
            <HideItems hide={view} set={set} />
          </>}
          {menu.name === 'group' && <>
            <h4>Group positions by</h4>
            {Object.entries(GROUPS).map(([k, label]) => <MenuItem key={k} on={view.group === k} onClick={() => { set({ group: k }); shut() }}>{label}</MenuItem>)}
          </>}
          {menu.name === 'columns' && <>
            <h4>Columns</h4>
            {[...view.cols, ...ALL_COLUMNS.filter((c) => !view.cols.includes(c))].map((c) => {
              const i = view.cols.indexOf(c)
              const move = (by) => { const cols = [...view.cols]; [cols[i], cols[i + by]] = [cols[i + by], cols[i]]; set({ cols }) }
              return (
                <div key={c} className={s.colRow}>
                  <MenuItem on={i >= 0} onClick={() => set({ cols: i >= 0 ? view.cols.filter((x) => x !== c) : [...view.cols, c] })}>{COLUMNS[c].label}</MenuItem>
                  {i >= 0 && <>
                    <button type="button" className={s.ctrl} disabled={i === 0} aria-label={`Move ${COLUMNS[c].label} left`} title="Move left" onClick={() => move(-1)}><UIcon name="chevronUp" size={13} gold={false} /></button>
                    <button type="button" className={s.ctrl} disabled={i === view.cols.length - 1} aria-label={`Move ${COLUMNS[c].label} right`} title="Move right" onClick={() => move(1)}><UIcon name="chevronDown" size={13} gold={false} /></button>
                  </>}
                </div>
              )
            })}
            <hr />
            <MenuItem icon="refresh" onClick={() => set({ cols: DEFAULT_COLUMNS, sort: { key: 'pct', dir: 'desc' } })}>Reset columns</MenuItem>
          </>}
          {menu.name === 'row' && menu.row && <>
            {menu.row.kind === 'share' && <MenuItem icon="edit" onClick={() => { shut(); edit(menu.row) }}>{menu.row.broker ? 'Edit stop, setup and notes' : 'Edit position'}</MenuItem>}
            {!menu.row.broker && menu.row.kind === 'share' && <MenuItem icon="plus" onClick={() => { shut(); form.current?.more(menu.row) }}>Add shares</MenuItem>}
            {!menu.row.broker && <MenuItem icon="check" onClick={() => { shut(); form.current?.close(menu.row) }}>Close position</MenuItem>}
            {!menu.row.broker && <MenuItem icon="trash" red onClick={() => { shut(); form.current?.remove(menu.row, menu.anchor) }}>Delete</MenuItem>}
            {menu.row.broker && menu.row.kind === 'option' && <p className={s.none}>Kept up to date by your broker.</p>}
          </>}
          {menu.name === 'more' && <>
            {floatNewWidget && <MenuItem icon="star" onClick={() => { const r = root.getBoundingClientRect(); shut(); floatNewWidget('watchlist', { x: Math.round(r.left + 40), y: Math.round(r.top + 60) }, { watchKey: 'positions', watchName: 'My positions', watchTab: 'mine', libraryRail: false }) }}>Show as a watchlist</MenuItem>}
            <MenuItem icon="plus" onClick={add}>Add a position</MenuItem>
            <hr />
            <MenuItem on={view.tight} onClick={() => set({ tight: !view.tight })}>Tighter rows</MenuItem>
            <h4>Tabs to show</h4>
            {TABS.map(([k, label]) => { const on = !view.tabsOff.includes(k); return <MenuItem key={k} on={on} disabled={on && tabs.length === 1} onClick={() => set({ tabsOff: on ? [...view.tabsOff, k] : view.tabsOff.filter((x) => x !== k) })}>{label}</MenuItem> })}
          </>}
        </PortfolioMenu>
      )}
    </div>
  )
}
const MENU_NAMES = { accounts: 'Accounts', hide: 'Hide figures', group: 'Group positions', columns: 'Columns', row: 'Position', more: 'Portfolio options' }
