// The chart header's identity label (logo + "TICKER (Name)" title), shared by the symbol search button (SymbolSearch)
// and a read-only chart header (ChartIdentityRow), so both wear the same title. Its own module: the many test files that
// mock SymbolSearch need nothing from it.
import CompanyLogo from '../CompanyLogo'
import uctMark from '../intro/assets/compass-mark.webp'
import styles from './SymbolSearch.module.css'

// T3 integrated chart header only (splitLabel): "SPY (State Street …)" renders as a ticker
// span + a name span so the header can style them apart. Same text content order, so the
// label still reads "SPY State Street …" to assistive tech. Anything that does not match
// the "TICKER (Name)" shape renders unchanged.
function splitSymLabel(label, customColor = false, reserveName = false) {
  const m = typeof label === 'string' ? /^(\S+) \((.+)\)$/.exec(label) : null
  // customColor: the member set a title colour — mark the spans so the header leaves it alone.
  const c = customColor ? { 'data-sym-custom': '' } : null
  // ⭐ (2026-11-29, zero shifts item 2) a name RESERVED for this symbol (its name was not known at the first render: a
  // first-ever symbol on this device) sits in a fixed room before and after it lands, so the row's fit, decided before the
  // paint, never changes when it lands (a longer name ellipsizes in the room)
  const r = reserveName ? { 'data-sym-name-reserve': '' } : null
  if (reserveName === 'whole') {
    // (review of #3350, A2) the company mode: the label IS the name (the symbol until it lands): one room for all of it
    if (typeof label !== 'string' || !label) return label
    return <span data-sym-name="" {...c} {...r}>{label}</span>
  }
  if (!m) {
    if (!reserveName || typeof label !== 'string' || !label) return label
    return <><span data-sym-ticker="" {...c}>{label}</span> <span data-sym-name="" {...c} {...r} aria-hidden="true" /></>
  }
  return <><span data-sym-ticker="" {...c}>{m[1]}</span> <span data-sym-name="" {...c} {...r}>{m[2]}</span></>
}

/** The chart header's identity label: the logo (or the UCT mark) and the label, its "TICKER (Name)" split into a ticker
 *  and a name span when `splitLabel` (the chart header's look). ONE element for the search button below and for a
 *  read-only header (StaticSymbolBadge), so a chart you cannot re-target wears the same title (owner 2026-12-19). */
export function SymbolLabel({ displayLabel, logoSym = null, brandLogo = false, splitLabel = false, fullLabel = false, labelColor = null, reserveName = false }) {
  return (
    <span
      className={styles.labelWrap}
      data-sym-wrap=""
      style={{ ...(fullLabel ? { maxWidth: 'none' } : null), ...(labelColor ? { color: labelColor } : null) }}
    >
      {logoSym ? (
        <span className={styles.labelLogo}><CompanyLogo sym={logoSym} name={displayLabel} size={splitLabel ? 20 : 16} round /></span>
      ) : brandLogo ? (
        <span className={styles.labelLogo}>
          <img src={uctMark} alt="Uncharted Territory" width={20} height={20} style={{ display: 'block', objectFit: 'contain' }} />
        </span>
      ) : null}
      {/* ⭐ THE SAME TEST ID THE STATIC BRANCH USES. ChartIdentityRow has
          always CLAIMED both branches render under `sym-label` ("Same test id
          the SymbolSearch branch renders under") — it was not true, and the
          workspace always takes THIS branch, so any probe of the visible
          identity silently found nothing. Making the comment true costs one
          attribute and makes the member-visible ticker addressable. */}
      <span data-testid="sym-label" className={styles.labelText} style={fullLabel ? { overflow: 'visible', textOverflow: 'clip', whiteSpace: 'nowrap' } : undefined}>{splitLabel ? splitSymLabel(displayLabel, !!labelColor, reserveName) : displayLabel}</span>
    </span>
  )
}

/** A chart header's title that is not a search (the host fixed the symbol): the search button's own look and label. */
export function StaticSymbolBadge(props) {
  return (
    <div className={styles.badge} style={{ justifyContent: 'flex-start', width: 'auto', cursor: 'default' }}>
      <SymbolLabel fullLabel {...props} />
    </div>
  )
}

