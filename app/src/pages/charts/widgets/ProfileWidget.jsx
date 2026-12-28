/**
 * Stock Profile widget — a per-stock dossier for whichever symbol is selected on
 * this widget's color group. Mirrors the Model Book info panel, but LIVE for the
 * current (YTD) year:
 *   • a top row of three YTD stats — YTD gain · low→high / high→low · avg daily $ vol
 *   • the last 4 reported earnings (EPS / % chg / revenue / % chg)
 *   • the AI company description + this-year thematic narrative
 *
 * Data comes from one endpoint (/api/stock-brief/{sym}); the AI profile reuses the
 * Model Book's own generation (generated once per stock, then cached). Appearance
 * (canvas + text/accent colors) is a per-widget ⚙ blob persisted globally like the
 * News widget's, applied as CSS variables.
 */
import { useDockedSettingsState } from '../density/widgetDock'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWorkspace, useLinkedSym } from '../WorkspaceContext'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['theme']
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { menuThemeVars } from '../../../utils/dividerColor'
import useStockBrief from '../../../hooks/useStockBrief'
import useMobileSWR from '../../../hooks/useMobileSWR'
import UIcon from '../../../components/ui/UIcon'
import CompanyLogo from '../../../components/CompanyLogo'
import NewsSettingsPanel from './NewsSettingsPanel'
import {
  mergeProfileWidgetSettings, profileWidgetStyleVars, profileDefaultsForTheme,
} from './profileWidgetSettings'
import styles from './ProfileWidget.module.css'
import {
  fmtAge, fmtEarnDate, fmtEps, fmtPct, fmtQuarter, fmtRevenue, fmtShares, fmtVol,
  pctCell, websiteDomain,
} from '../../../utils/profileFormat'
import UctCtrlPortal from '../UctCtrlPortal'  // owner 11-14: the ⚙ goes top-right on the board

import { isPairShaped } from '../../../lib/pairShape'
import DockCoin from './DockCoin'
import JournalDoor from './JournalDoor'
import { useWidgetDoor } from '../widgetDoors'
import { buildProfileCapture, peerSyms, profileHasContent } from './captures/profileCapture'
import { fmtStamp } from './captures/boardOpts'
const jsonFetcher = (url) => fetch(url).then(r => (r.ok ? r.json() : null))

// `frozen`: what a note captured (captures/profileCapture.js), drawn by this same widget with nothing live.
export default function ProfileWidget({ color, opts, onOptsChange, frozen = null }) {
  // (2026-12-02, zero-network item 6) the group's symbol AFTER the charts paint (WorkspaceContext.useLinkedSym), as
  // News and Options Flow take it: read through useWorkspace's getter, this widget re-rendered and refetched
  // inside the press's task, in front of the charts' frame. Only the setter comes from useWorkspace now.
  const { setGroupSym } = useWorkspace()
  const linkedSym = useLinkedSym(color) || null
  const sym = frozen ? frozen.symbol : linkedSym
  const coin = !frozen && isPairShaped(sym || '')      // its own card below; the name still comes from the brief

  // ── Appearance settings (⚙) — PER-WIDGET (this widget's own opts.settings) so one
  // Profile widget's look never touches another, or the same widget in another layout.
  // A widget with NO explicit look uses the DEFAULTS FOR THE CURRENT APP THEME (light
  // → white canvas + dark text), so both the ⚙ swatches AND the rendered widget follow
  // the site theme until the user picks colors. Reset clears back to that.
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const placedTheme = usePlacedTheme()
  const settings = useMemo(
    () => mergeProfileWidgetSettings(opts?.settings ?? profileDefaultsForTheme(placedTheme)),
    [opts?.settings, prefs.theme],
  )
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()   // Widget Settings window (density/widgetDock)
  const settingsBtnRef = useRef(null)
  const rootRef = useRef(null)
  const patchSettings = useCallback(
    (patch) => onOptsChange?.({ ...(opts || {}), settings: { ...settings, ...patch } }),
    [opts, settings, onOptsChange],
  )
  const resetSettings = useCallback(
    () => onOptsChange?.({ ...(opts || {}), settings: null }),
    [opts, onOptsChange],
  )
  const rootStyle = useMemo(() => profileWidgetStyleVars(settings), [settings])
  const menuVars = useMemo(() => {
    const canvas = settings.bgMode === 'gradient' ? (settings.bgGradient?.top || settings.bg) : settings.bg
    return menuThemeVars(canvas) || {}
  }, [settings])

  // ── Data — poll fast while the AI profile generates, then settle ──
  const [fastPoll, setFastPoll] = useState(false)
  const brief = useStockBrief(frozen ? null : sym, { generating: fastPoll })
  const { status, company, stats, earnings, profile } = frozen ? { ...frozen, status: 'ready' } : brief
  useEffect(() => { setFastPoll(status === 'generating') }, [status])

  // Slow-moving fundamentals for the Key Stats grid (own cached, never-blocking
  // endpoint) — refreshed every 10 min, no need to ride the 30s brief cadence.
  const { data: liveFund } = useMobileSWR(
    sym && !frozen && !coin ? `/api/fundamentals/${encodeURIComponent(sym)}` : null,
    jsonFetcher,
    { refreshInterval: 600000, dedupingInterval: 60000, revalidateOnFocus: false },
  )
  const fund = frozen ? frozen.fund : liveFund
  // Key metrics (always shown; '—' when unavailable).
  const keyItems = useMemo(() => ([
    { label: 'Market Cap', value: fund?.market_cap || '—' },
    { label: 'Next Earnings', value: fmtEarnDate(fund?.next_earnings) },
    { label: 'Float', value: fmtShares(fund?.float_shares) },
    { label: 'Short Interest', value: fund?.short_pct_float != null ? `${Number(fund.short_pct_float).toFixed(1)}%` : '—' },
    { label: 'Inst. Own', value: fund?.inst_own_pct != null ? `${Number(fund.inst_own_pct).toFixed(1)}%` : '—' },
    { label: 'Age', value: fmtAge(fund?.inception) },
  ]), [fund])
  // Company profile rows (only shown when present).
  const infoItems = useMemo(() => {
    const out = []
    if (fund?.website) {
      out.push({
        label: 'Website',
        value: (
          <a className={styles.link} href={fund.website} target="_blank" rel="noreferrer">
            {websiteDomain(fund.website)}
          </a>
        ),
      })
    }
    if (fund?.hq) out.push({ label: 'Headquarters', value: fund.hq })
    if (fund?.ceo) out.push({ label: 'CEO', value: fund.ceo })
    if (fund?.employees != null) out.push({ label: 'Employees', value: Number(fund.employees).toLocaleString() })
    return out
  }, [fund])

  // Sympathy stocks — the closest related names from the SAME group-peers engine
  // the Multi-Chart group feature uses (theme holdings → industry cohort → AI
  // peers). Cached hard on the backend (~6h), so fetch once per symbol.
  const { data: peersData } = useMobileSWR(
    sym && !frozen ? `/api/groups/peers?sym=${encodeURIComponent(sym)}&n=10` : null,
    jsonFetcher,
    { refreshInterval: 0, dedupingInterval: 3600000, revalidateOnFocus: false },
  )
  const peers = useMemo(() => (frozen ? frozen.peers || [] : peerSyms(peersData, sym)), [frozen, peersData, sym])

  // Not offered while the AI profile is still being written: the note would keep the half without it.
  const canSend = !frozen && !!sym && status !== 'generating' && status !== 'loading' && profileHasContent({ stats, earnings, profile })
  const buildCapture = () => (canSend ? { capture: buildProfileCapture({ sym, company, stats, earnings, profile, fund, peers }), label: sym } : null)
  useWidgetDoor(() => ({ capture: () => { const b = buildCapture(); return b && { kind: 'profile', ...b } } }))

  const hasStats = !!stats && (stats.ytd_gain_pct != null || stats.avg_dollar_vol != null)
  const year = frozen?.statYear || new Date().getFullYear()
  const gainDir = stats?.ytd_gain_pct == null ? 0 : (stats.ytd_gain_pct >= 0 ? 1 : -1)
  const rangeUp = stats?.range_dir !== 'down'
  const rangeLabel = rangeUp ? 'Low → High' : 'High → Low'

  const dirClass = (d) => (d > 0 ? styles.up : d < 0 ? styles.down : styles.neutral)
  // Earnings surprise cells use their OWN (separately configurable) colors.
  const surpClass = (d) => (d > 0 ? styles.surpUp : d < 0 ? styles.surpDown : styles.neutral)

  return (
    <div ref={rootRef} className={styles.root} style={rootStyle}>
      {settingsOpen && (
        <NewsSettingsPanel
          title="Stock profile settings"
          widgetType="profile"
          perfLabel="Performance"
          extraSections={[{
            label: 'Header',
            rows: [
              { key: 'headerColor', label: 'Header color', hint: 'ticker & name' },
              { key: 'headerShow', label: 'Show', type: 'segmented', options: [
                { key: 'both', label: 'Both' },
                { key: 'ticker', label: 'Ticker' },
                { key: 'company', label: 'Company' },
              ] },
            ],
          }, {
            label: 'Earnings Surprise',
            rows: [{ key: 'surpUpColor', label: 'Positive' }, { key: 'surpDownColor', label: 'Negative' }],
          }]}
          settings={settings}
          onChange={patchSettings}
          onReset={resetSettings}
          onClose={() => setSettingsOpen(false)}
          gearEl={settingsBtnRef.current}
          hostEl={rootRef.current}
          themeVars={menuVars}
        />
      )}

      {/* Header: logo + ticker + company name + gear.
          `headerShow` (⚙) chooses ticker / company / both. */}
      <div className={styles.bar} data-chrome="subrow">
        <span className={styles.symWrap}>
          {sym && <CompanyLogo sym={sym} size={18} name={company} round />}
          {settings.headerShow !== 'company' && <span className={styles.sym}>{sym || '—'}</span>}
          {sym && company && settings.headerShow === 'both' && <span className={styles.company}>({company})</span>}
          {sym && company && settings.headerShow === 'company' && <span className={styles.sym}>{company}</span>}
          {sym && !company && settings.headerShow === 'company' && <span className={styles.sym}>{sym}</span>}
        </span>
        {frozen && <span className={styles.stamp}>{fmtStamp(frozen.asof)}</span>}
        <JournalDoor widgetId="profile" what="this profile" ready={canSend} build={buildCapture} />
        {!frozen && <UctCtrlPortal><button
          ref={settingsBtnRef}
          type="button"
          className={`${styles.gearBtn}${settingsOpen ? ' ' + styles.gearBtnActive : ''}`}
          data-guide="widget.settings" onClick={() => setSettingsOpen(o => !o)}
          title="Stock Profile settings"
          aria-label="Stock Profile settings"
        ><UIcon name="gear" size={13} /></button></UctCtrlPortal>}
      </div>

      {!sym && (
        <div className={styles.empty}>
          Link this widget's color group to a stock to see its profile.
        </div>
      )}

      {coin && (
        <div className={styles.scroll}>
          <DockCoin sym={sym} header={false} />
          {peers.length > 0 && (
            <div className={styles.sympWrap}>
              <div className={styles.sectionLabel}>Other coins</div>
              <div className={styles.chips}>
                {peers.map(t => (
                  <button key={t} type="button" className={styles.chip} onClick={() => setGroupSym?.(color, t, { byPress: 'click' })} title={`Show ${t}`}>{t}</button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {sym && !coin && (
        <div className={styles.scroll}>
          {/* ── Top row: three YTD stats ── */}
          <div className={styles.statRow}>
            <div className={styles.stat}>
              <div className={styles.statLabel}>{year} Gain</div>
              <div className={`${styles.statValue} ${dirClass(gainDir)}`}>
                {hasStats ? fmtPct(stats?.ytd_gain_pct) : '—'}
              </div>
            </div>
            <div className={styles.stat}>
              <div className={styles.statLabel}>{rangeLabel}</div>
              <div className={`${styles.statValue} ${dirClass(rangeUp ? 1 : -1)}`}>
                {stats?.range_pct != null ? fmtPct(stats.range_pct) : '—'}
              </div>
            </div>
            <div className={styles.stat}>
              <div className={styles.statLabel}>Avg Daily $ Vol</div>
              <div className={styles.statValue}>{fmtVol(stats?.avg_dollar_vol)}</div>
            </div>
          </div>

          {/* ── Company description + this-year thematic narrative ── */}
          {(profile?.company_desc || profile?.run_story) ? (
            <div className={styles.prose}>
              {profile.company_desc && <p className={styles.desc}>{profile.company_desc}</p>}
              {profile.run_story && <p className={styles.story}>{profile.run_story}</p>}
            </div>
          ) : status === 'generating' ? (
            <div className={styles.generating}>
              <span className={styles.spinner} /> Writing company profile…
            </div>
          ) : null}

          {/* ── Earnings: last 4 reported quarters ── */}
          {earnings && earnings.length > 0 && (
            <div className={styles.earnWrap}>
              <div className={styles.sectionLabel}>Last {earnings.length} Earnings</div>
              <table className={styles.earnTable} aria-label={`Last ${earnings.length} earnings`}>
                <thead>
                  <tr>
                    <th scope="col" className={styles.thLeft}>Quarter</th>
                    <th scope="col" className={styles.thNum}>EPS</th>
                    <th scope="col" className={styles.thNum} aria-label="EPS Surprise">Surprise</th>
                    <th scope="col" className={styles.thNum}>Revenue</th>
                    <th scope="col" className={styles.thNum} aria-label="Revenue Surprise">Surprise</th>
                  </tr>
                </thead>
                <tbody>
                  {earnings.map((r, i) => {
                    const eps = pctCell(r.eps_surprise_pct)
                    const rev = pctCell(r.revenue_surprise_pct)
                    return (
                      <tr key={`${r.year}-${r.quarter}-${i}`}>
                        <td className={styles.tdLeft}>{fmtQuarter(r)}</td>
                        <td className={styles.tdNum}>{fmtEps(r.eps_actual)}</td>
                        <td className={`${styles.tdNum} ${surpClass(eps.dir)}`}>{eps.text}</td>
                        <td className={styles.tdNum}>{fmtRevenue(r.revenue_actual)}</td>
                        <td className={`${styles.tdNum} ${surpClass(rev.dir)}`}>{rev.text}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* ── More Info: 4 key metrics + company profile ── */}
          <div className={styles.keyWrap}>
            <div className={styles.sectionLabel}>More Info</div>
            <div className={styles.keyGrid}>
              {keyItems.map(it => (
                <div key={it.label} className={styles.keyItem}>
                  <span className={styles.keyLabel}>{it.label}</span>
                  <span className={styles.keyVal}>{it.value}</span>
                </div>
              ))}
            </div>
            {infoItems.length > 0 && (
              <div className={styles.infoList}>
                {infoItems.map(it => (
                  <div key={it.label} className={styles.infoRow}>
                    <span className={styles.keyLabel}>{it.label}</span>
                    <span className={styles.keyVal}>{it.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── Sympathy stocks (clickable peer chips) ── */}
          {peers.length > 0 && (
            <div className={styles.sympWrap}>
              <div className={styles.sectionLabel}>Sympathy Stocks</div>
              <div className={styles.chips}>
                {peers.map(t => (frozen ? <span key={t} className={styles.chip}>{t}</span> :
                  <button
                    key={t}
                    type="button"
                    className={styles.chip}
                    onClick={() => setGroupSym?.(color, t, { byPress: 'click' })}
                    title={`Show ${t}`}
                  >{t}</button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
