/**
 * watchlistAutoPopulate.guard.test.js
 *
 * The Watchlist tab used to open EMPTY for every role and print
 *   "No bull picks. Click \"Auto-Fill from Scanner\" to populate."
 * over both columns — while that button sat inside the `isAdmin` block. A
 * member was handed an instruction naming a control that was not on their
 * screen, and the only way they could build the list was the `+` on every
 * Scanner Suggestions row, twenty clicks for what an admin did in one.
 *
 * Owner, 2027-01-01: "We want to find the best ones for them, what is the
 * point of them adding them on their own." So the list builds itself on
 * arrival, for everyone.
 *
 * These are STRUCTURAL assertions over the source text, the same idiom as
 * detailPanelColumns.guard.test.js and wiring.guard.test.js. OptionsFlow.jsx
 * is ~10k lines, partner-owned and all inline styles; rendering it to assert
 * this would be a far larger fixture than the behaviour is worth, and the
 * failure mode being guarded is a well-meaning edit to the effect's deps or
 * its guards, which reads fine in review and is visible here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const CODE = fs.readFileSync(
  path.join(__dirname, '..', 'OptionsFlow.jsx'), 'utf8')
// The cap-resolver guards read flowCompute too: the defect they pin is the two
// files disagreeing, so a guard that reads only one of them cannot see it.
const COMPUTE = fs.readFileSync(
  path.join(__dirname, 'flowCompute.js'), 'utf8')

describe('Watchlist auto-populate: it fills itself, for every role', () => {
  const effect = () => CODE.slice(
    CODE.indexOf('const wlAutoKey = useRef(null)'),
    CODE.indexOf('// NOTE: Auto-save of "top 20 per CSV date'))

  it('the effect exists and is scoped to the Watchlist tab', () => {
    expect(CODE).toContain('const wlAutoKey = useRef(null)')
    expect(CODE).toContain('if (tab !== "Watchlist") return;')
  })

  it('it calls the SAME builder the Auto-Fill button calls', () => {
    // Not a second ranker. If this forks, an admin pressing the button and a
    // member arriving on the tab see different top 20s for the same day.
    const e = effect()
    expect(e.length).toBeGreaterThan(200)
    expect(e).toContain('wlPopulate();')
    expect(e).not.toContain('wlPopulateUnusual')
  })

  it('⛔ it REFILLS when a selection changes', () => {
    // The chips drive what gets ranked, so a stale list under a new selection
    // would misrepresent what the member picked. A boolean latch got this wrong.
    const e = effect()
    expect(e).toContain('const key = capFilter + "|" + dataMode + "|" + wlDteFilter;')
    expect(e).toContain('if (wlAutoKey.current === key) return;')
    for (const dep of ['capFilter', 'dataMode', 'wlDteFilter']) {
      expect(e).toMatch(new RegExp(`\\}, \\[[^\\]]*${dep}[^\\]]*\\]`))
    }
  })

  it('⛔ a fresh FD alone does NOT refill (no clobber mid-curation)', () => {
    // The 60s market-hours poll hands down a new FD on every tick. The key is
    // what stops that from rebuilding the list under an admin who is curating.
    const e = effect()
    const keyGuard = e.indexOf('if (wlAutoKey.current === key) return;')
    expect(keyGuard).toBeGreaterThan(-1)
    expect(keyGuard).toBeLessThan(e.indexOf('wlPopulate();'))
    expect(e).not.toContain('wlAutoKey.current = null')
  })

  it('⛔ only the FIRST fill yields to rows already present', () => {
    // A desk list from /api/watchlist/load beats the scanner on arrival, so
    // restoring the Save button later needs no change here. A later selection
    // change is an explicit member action and DOES replace the list.
    const e = effect()
    expect(e).toContain('const firstFill = wlAutoKey.current === null;')
    expect(e).toContain('if (firstFill && (wlBull.length || wlBear.length)) return;')
    // ⛔ `firstFill` must be READ BEFORE the key is stored. Storing first makes
    // `wlAutoKey.current === null` permanently false, so firstFill is always
    // false and the very first fill clobbers a desk list it was meant to yield
    // to. Asserting only that the store precedes the `if` does NOT catch that:
    // the swapped version keeps that order and the guard went green on it.
    expect(e.indexOf('const firstFill = wlAutoKey.current === null;'))
      .toBeLessThan(e.indexOf('wlAutoKey.current = key;'))
    expect(e.indexOf('wlAutoKey.current = key;'))
      .toBeLessThan(e.indexOf('if (firstFill &&'))
  })

  it('⚠️ it waits for ALL THREE feature fetches, not just the flow data', () => {
    // thresholds drives passesCuratedGate; topFlowPicks drives the EXIT
    // penalty in the dedup ranker. Firing before they land silently builds a
    // DIFFERENT top 20 than the button does.
    expect(CODE).toContain('const FEATURE_FETCH_KEYS = ["thresholds", "wlDates", "topFlowPicks"];')
    expect(CODE).toContain('if (featureSettledN < FEATURE_FETCH_KEYS.length) return;')
  })

  it('the settle counter counts a FAILED fetch as settled', () => {
    // Otherwise a dead thresholds endpoint leaves every member on an empty
    // Watchlist forever. `.finally`, not `.then`.
    expect(CODE).toContain('.finally(() => markSettled(key));')
    const once = CODE.slice(
      CODE.indexOf('const once = (key, run) => {'),
      CODE.indexOf('once("thresholds"'))
    expect(once).toContain('.catch(() => { _featureFetched.current[key] = false; })')
  })

  it('FEATURE_FETCH_KEYS names exactly the keys the effect fetches', () => {
    // Derived, not typed twice: a fourth `once(...)` added without extending
    // the list would make the auto-fill fire before it lands.
    const effect = CODE.slice(
      CODE.indexOf('const once = (key, run) => {'),
      CODE.indexOf('}, [tab]);'))
    const fetched = [...effect.matchAll(/once\("([a-zA-Z]+)"/g)].map(m => m[1])
    const declared = JSON.parse(
      CODE.match(/const FEATURE_FETCH_KEYS = (\[[^\]]+\]);/)[1].replace(/'/g, '"'))
    expect(fetched.sort()).toEqual([...declared].sort())
  })
})

describe('Watchlist: the selections drive what gets FILLED, not just shown', () => {
  it('⛔ ONE DTE band table, and both old copies call it', () => {
    // The render and Scanner Suggestions each had their own if-chain and they
    // disagreed on an unparseable DTE. The fill path would have been a third.
    expect(CODE).toContain('const DTE_BANDS = {')
    expect(CODE).toContain('function dteInBand(dte, band) {')
    expect((CODE.match(/const DTE_BANDS = \{/g) || []).length).toBe(1)
    // The if-chain itself is gone from every call site.
    expect((CODE.match(/if \(wlDteFilter === "1-2W"\) return dte >= 5/g) || []).length).toBe(0)
    expect(CODE).toContain('const dteOk = (item) => dteInBand(getDTE(item), wlDteFilter);')
    expect(CODE).toContain('const dteOkSugg = (c) => dteInBand(c.DTE == null ? -1 : c.DTE, wlDteFilter);')
  })

  it('⭐ an unknown DTE passes EVERY band, never hidden', () => {
    // Hiding a contract whose expiry could not be parsed loses real flow to a
    // data defect, and the member cannot tell that is what happened.
    const fn = CODE.slice(CODE.indexOf('function dteInBand'),
                          CODE.indexOf('function dteInBand') + 260)
    expect(fn).toContain('if (dte == null || dte < 0) return true;')
  })

  it('the scanner fill ranks WITHIN the cap and DTE selection', () => {
    // Not "rank everything, then hide": picking 180+d must build the top 20
    // LEAPS, not show whichever LEAPS survived an all-expiry cut.
    expect(CODE).toContain('const dteFillOk = c => dteInBand(c.DTE == null ? -1 : c.DTE, wlDteFilter);')
    for (const dir of ['BULL', 'BEAR']) {
      expect(CODE).toContain(
        `FD.CONV.filter(c=>c.dir==="${dir}" && wlTabFilter(c) && capFilterOk(c) && dteFillOk(c) && passesCuratedGate(c))`)
    }
  })

  it('⛔ Fill from Unusual honours the SAME selections', () => {
    // It honoured neither until 2027-01-01, so pressing it silently made every
    // chip above it stop meaning anything.
    expect(CODE).toContain('const selectionOk = c => capFilterOkU(c) && dteFillOkU(c);')
    for (const dir of ['BULL', 'BEAR']) {
      expect(CODE).toContain(
        `uniqueTicker(sorted.filter(c=>c.dir==="${dir}" && selectionOk(c))).slice(0,20)`)
    }
  })
})

describe('Watchlist: the member-facing controls', () => {
  // ⚠️ Anchored on `wlOILoading`, NOT on the string "Fetch Live OI": that label
  // appears on SIX other tabs earlier in the file, so indexOf() found one above
  // the Watchlist header and sliced backwards to an empty string -- a helper
  // that silently returns "" makes every assertion under it vacuous.
  const header = () => CODE.slice(
    CODE.indexOf('Auto-scored from flow data.'),
    CODE.indexOf('wlOILoading?"Fetching…"'))

  it('both FILLS are reachable without isAdmin', () => {
    const h = header()
    expect(h.length).toBeGreaterThan(500)
    const fillIdx = h.indexOf('<button onClick={wlPopulate}')
    const unusualIdx = h.indexOf('<button onClick={wlPopulateUnusual}')
    expect(fillIdx).toBeGreaterThan(-1)
    expect(unusualIdx).toBeGreaterThan(-1)
    // No `isAdmin &&` opens between the date select and the first fill.
    const beforeFill = h.slice(0, fillIdx)
    expect(beforeFill).not.toContain('{isAdmin && (<>')
  })

  it('⛔ Clear All STAYS admin-only', () => {
    // A member who empties the list has no Save, no date dropdown and no
    // second Auto-Fill habit to get it back.
    const h = header()
    const clearIdx = h.indexOf('setWlBull([]);setWlBear([]);setWlRemoved([])')
    expect(clearIdx).toBeGreaterThan(-1)
    expect(h.slice(Math.max(0, clearIdx - 200), clearIdx)).toContain('{isAdmin && (')
  })

  it('⛔ the Discord push block stays admin-only', () => {
    const pushIdx = CODE.indexOf('Discord push — admin-only')
    expect(pushIdx).toBeGreaterThan(-1)
    expect(CODE.slice(pushIdx, pushIdx + 400)).toContain('{isAdmin && (')
  })

  it('⭐ the Watchlist DATE select stays open to every member', () => {
    // Owner decision 2027-01-01: "Leave it so that they can take a look for the
    // previous days." It is the ONLY ungated control in that header, sitting
    // beside four isAdmin blocks, so it reads like a copy-paste omission --
    // which is precisely how a deliberate absence gets "tidied" into a gate.
    // It is a READ: wlLoad calls GET /load/{day} (require_flow_user) and writes
    // nothing, so gating it would protect nothing and cost members the back days.
    const h = header()
    expect(h.length).toBeGreaterThan(500)
    const at = h.indexOf('aria-label="Watchlist date"')
    expect(at, 'the Watchlist date select is gone from the header').toBeGreaterThan(-1)
    // ⛔ No isAdmin gate may open between the header start and it.
    // ⚠ Matched as /isAdmin\s*&&/, NOT the literal '{isAdmin && (': a mutant
    // that writes '{isAdmin && wlDates.length>0 && (' gates the select while
    // containing no such literal, and the literal form scored it GREEN.
    // The one isAdmin that legitimately precedes the select is the help text's
    // ternary ('{isAdmin?"; Edit sets score...'), which has no '&&', so this
    // catches every gate without firing on that.
    expect(h.slice(0, at), 'the Watchlist date select was put behind isAdmin')
      .not.toMatch(/isAdmin\s*&&/)
  })

  it('the date select carries the comment saying that is deliberate', () => {
    // Without the note the next reader sees one bare select among four gated
    // controls and has nothing telling them it was decided, not forgotten.
    const at = CODE.indexOf('DELIBERATELY open to every member')
    expect(at, 'the date-select decision comment was removed').toBeGreaterThan(-1)
    // Window is 1400 against a measured span of 946: wide enough for the
    // comment, far narrower than the distance to anything else, and the
    // anchor it looks for occurs exactly once in the file.
    expect(CODE.slice(at, at + 1400),
      'the decision comment no longer sits above the date select')
      .toContain('aria-label="Watchlist date"')
  })

  it('the empty state no longer names a button members cannot see', () => {
    expect(CODE).not.toContain('Click \\"Auto-Fill from Scanner\\" to populate')
    expect(CODE).toContain('No bull picks cleared the quality bar for this date.')
    expect(CODE).toContain('No bear picks cleared the quality bar for this date.')
  })
})

describe('Cap Filter: the chips COUNT and FILTER through one resolver', () => {
  // ⛔ The chips counted with `wlCapCheck` (which falls back to a per-ticker
  // lookup when a row's mktcap is 0) while `filterByCap` classified with a bare
  // `capBand(t.mktcap)`. A gap-fill row was therefore COUNTED in its bucket and
  // DROPPED by the filter that bucket's chip selects -- the chip's number was a
  // promise the click could not keep, and it fails in the direction a reader
  // cannot detect, because the list simply comes back smaller.

  it('filterByCap resolves through capOf, not a bare capBand', () => {
    const fn = COMPUTE.slice(
      COMPUTE.indexOf('export function filterByCap'),
      COMPUTE.indexOf('// ─── ETF / Index Detection'))
    expect(fn, 'filterByCap went back to a bare capBand(t.mktcap)')
      .not.toMatch(/capBand\(\s*t\.mktcap\s*\)/)
    expect(fn, 'filterByCap no longer resolves through capOf').toContain('capOf(t, lookup)')
    expect(fn, 'filterByCap stopped building the lookup it resolves against')
      .toContain('buildCapLookup(trades)')
  })

  it('the lookup is built from the set being filtered', () => {
    // Building it from some other set would classify a row against market caps
    // that are not in the data the member is looking at.
    const fn = COMPUTE.slice(
      COMPUTE.indexOf('export function filterByCap'),
      COMPUTE.indexOf('// ─── ETF / Index Detection'))
    expect(fn.indexOf('buildCapLookup(trades)'))
      .toBeLessThan(fn.indexOf('trades.filter('))
  })

  it('capOf reads BOTH row spellings, so clusters and trades resolve alike', () => {
    // CONV clusters spell the symbol `sym`; trade rows spell it `S`. The chips
    // count trades and the row badges classify clusters: if capOf read only one
    // spelling, the badge and the count would disagree by construction.
    const fn = COMPUTE.slice(
      COMPUTE.indexOf('export function capOf'),
      COMPUTE.indexOf('export function filterByCap'))
    expect(fn, 'capOf stopped reading the trade-row spelling `S`').toContain('t.S')
    expect(fn, 'capOf stopped reading the cluster spelling `sym`').toContain('t.sym')
  })

  it('the page does not keep its own second copy of either function', () => {
    // The whole point of the change: one resolver, imported, not re-typed.
    expect(CODE, 'OptionsFlow.jsx re-inlined the capLookup builder')
      .not.toMatch(/if \(sym && mc > 0 && \(!map\[sym\]/)
    // ⚠ Anchored on wlCapCheck's OWN body, not on the shape `const cap =
    // capBand(c.mktcap)`: that line also occurs twice in the unusual-anomaly
    // code, which is not a cap FILTER and is deliberately untouched. A guard
    // that matched the whole file went red on code this change never touched.
    const wl = CODE.slice(CODE.indexOf('const wlCapCheck ='),
                          CODE.indexOf('const wlCapCheck =') + 220)
    expect(wl, 'wlCapCheck re-inlined the capBand/lookup chain instead of calling capOf')
      .toContain('capOf(c, capLookup)')
    expect(wl, 'wlCapCheck grew a capBand call of its own again')
      .not.toContain('capBand(')
    for (const name of ['buildCapLookup', 'capOf']) {
      expect(CODE, `OptionsFlow.jsx no longer imports ${name}`).toContain(name)
    }
  })

  it('every cap predicate the CHIPS drive uses the shared resolver', () => {
    // A cap-filter predicate is one that compares against `capFilter`. Each must
    // resolve the same way, or one chip means different things on one screen.
    const predicates = [...CODE.matchAll(/!== capFilter\) return false;/g)]
    expect(predicates.length, 'the capFilter predicates moved; re-anchor this test')
      .toBeGreaterThan(0)
    for (const m of predicates) {
      const before = CODE.slice(Math.max(0, m.index - 260), m.index)
      expect(before, 'a capFilter predicate classifies with a bare capBand')
        .not.toMatch(/capBand\([a-zA-Z]+\.mktcap\)\s*$/)
    }
  })

  it('⚠ the Leaderboard\'s Unknown-to-Mid-Small fold is LEFT ALONE', () => {
    // Not an oversight: that surface deliberately puts genuinely-unknown tickers
    // under Mid-Small, and its own comment says so. Changing it would be an
    // unrequested behaviour change on a surface this work was not about, so the
    // guard pins it as a decision rather than letting a later pass "unify" it.
    expect(CODE, "the Leaderboard's deliberate Unknown fold was removed")
      .toContain('return capFilter === "Mid-Small" && cap === "Unknown";')
  })

  it('⚠ neither cap comment claims the three bands add up to All', () => {
    // They do not. Measured live 2027-01-01: All 1678 against
    // Mega 145 + Large 1136 + Mid-Small 233 = 1514, so 164 trades (~$11M) sit
    // under no chip -- a ticker whose every row is gap-filled resolves
    // "Unknown" and the per-ticker fallback has nothing to fall back to.
    // BOTH comments asserted otherwise (OptionsFlow.jsx since 2026-07-12,
    // flowCompute.js since this work), and the second cited the first, so the
    // overstatement had two authorities agreeing with each other.
    // ⛔ It is not cosmetic: a reader who believes it treats a band's count
    // as a partition of All, and "fixes" the shortfall by changing the shared
    // resolver -- which would re-break the count/filter agreement this file
    // exists to protect.
    for (const [name, src] of [['OptionsFlow.jsx', CODE], ['flowCompute.js', COMPUTE]]) {
      expect(src, name + ' claims the cap buckets reconcile with All again')
        .not.toMatch(/buckets reconcile|reconcile with All|bands reconcile/)
    }
    // And the measurement that settled it stays recorded, in both files.
    // ⚠ Asserted as the WHOLE phrase, not a bare '164': that number already
    // occurs elsewhere in OptionsFlow.jsx, so the loose form passes with this
    // comment deleted -- a guard that cannot fail is worse than no guard.
    expect(CODE, 'OptionsFlow.jsx lost the measured Unknown residue')
      .toContain('Mega 145 + Large 1136 + Mid-Small 233 = 1514')
    expect(COMPUTE, 'flowCompute.js lost the measured Unknown residue')
      .toContain('Mega + Large + Mid-Small = 1514')
  })
})
