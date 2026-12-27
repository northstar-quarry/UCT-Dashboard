/**
 * MobileCompanySheet — the desktop Company panel, full screen, for phones and tablets.
 *
 * ⛔ Why it exists (2026-12-12 visual review): the Company panel (Overview, Financials,
 * Earnings, Ownership, News) lives in ChartDetailDock, which only the desktop workspace
 * mounts, and the Fundamentals widget that used to carry an earnings table is hidden from
 * every add menu (HIDDEN_WIDGETS, owner 2026-11-13). So a member on a phone or tablet had no
 * way to see the earnings table at all.
 *
 * ⭐ ONE SOURCE OF TRUTH. It renders the SAME Dock* panels the desktop panel renders, under the
 * same SWR keys, so nothing is re-derived and nothing can drift from desktop. Only the frame
 * is new: a fullscreen Sheet with a tab row sized for a finger.
 */
import { useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import ErrorBoundary from '../../../components/ErrorBoundary'
import DockProfile from '../widgets/DockProfile'
import DockFinancials from '../widgets/DockFinancials'
import DockEarnings from '../widgets/DockEarnings'
import DockOwnership from '../widgets/DockOwnership'
import DockNews from '../widgets/DockNews'
import { companyTabFor, companyTabsFor } from '../widgets/chartDock'
import dock from '../widgets/ChartDetailDock.module.css'
import styles from './MobileCompanySheet.module.css'

export default function MobileCompanySheet({ open, onClose, sym, initialTab = 'earnings', onPickSymbol, className = '' }) {
  const [picked, setTab] = useState(initialTab)
  const tab = companyTabFor(sym, picked)
  const [newsFilter, setNewsFilter] = useState('all')
  if (!open) return null
  return (
    <Sheet
      open={open}
      onClose={onClose}
      variant="fullscreen"
      title={sym}
      ariaLabel={`${sym} company information`}
      className={className}
      bodyClassName={styles.body}
    >
      <div className={styles.tabs} role="tablist" aria-label="Company information">
        {companyTabsFor(sym).map(t => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`${styles.tab}${tab === t.key ? ' ' + styles.tabOn : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className={`${dock.dockBody} ${styles.panel}`} data-testid="mobile-company-panel">
        <ErrorBoundary
          key={`${tab}:${sym || ''}`}
          fallback={<div className={styles.failed}>This panel could not be displayed. Switch tabs to retry.</div>}
        >
          {tab === 'overview' && <DockProfile sym={sym} onPickSymbol={onPickSymbol} />}
          {tab === 'financials' && <DockFinancials sym={sym} />}
          {tab === 'earnings' && <DockEarnings sym={sym} />}
          {tab === 'ownership' && <DockOwnership sym={sym} />}
          {tab === 'news' && <DockNews sym={sym} sentiment={newsFilter} onSentiment={setNewsFilter} />}
        </ErrorBoundary>
      </div>
    </Sheet>
  )
}
