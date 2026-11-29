# UCT market-data inventory and Agent research gap analysis (2026-11-28)

**Basis.** A read-only analysis of master `c6eece4d5d` (detached worktree `C:/w/pl-data1128`). Paths are repo-relative, and `api/` is the backend. No backend was booted, no paid call was made, no production system was probed, and no market values are printed. Facts about production arming come from the PL brief and are marked as such.

**Agent status key**
- **A-vis**: served today through an MD-1 kind the model can read.
- **A-iso**: served today, but only to the member. The kind is model-isolated or its capability is `LOCAL_ONLY` (`api/services/uct_agent/turn.py:1339`). The model gets a value-free note (`turn_v2.py:120`, `turn.py:1443`).
- **P**: partial access. The note says what is missing.
- **N**: not accessible. `N(off)` means a kind is registered but switched off in production or excluded. `N(none)` means no kind exists.

**Licensing shorthand** (`api/services/provider_licensing_class.py`; `docs/terminal-research/09-security-licensing-cost/licensing-register.md`)
- **LA-disp**: cleared for member display only.
- **AI use is a separate gate in every case.** T-14 covers Massive numbers into Claude (R, unchanged). N-16 covers AI answers over vendor numbers (R). T-44 covers FMP numbers into AI (U, "no AI clause").
- **2026-11-28 owner answer** ("Everything is capable of being used…", register :105-128) moved options, COT and sentiment to LA, **for member display**. It did not move T-14 / N-16 / T-44.
- Public-domain sources (CFTC T-82, SEC T-83, Treasury T-95) are class **A**.

---

## 0. Summary counts

- **162 datasets in 13 families** (table rows below). Producer pipelines and caches that only feed a listed dataset are named in its row and not counted separately.
- **Agent status:**

| Status | Count |
|---|---|
| A-vis | 10 |
| A-iso | 37 |
| P | 23 |
| N(off) | 18 |
| N(none) | 74 |

  A = 47, P = 23, N = 92. Counted from the table's Agent column. Of the A rows, only 10 are values the model can read.

| Family | Rows |
|---|---|
| Prices, bars, reference | 1-17 |
| Fundamentals and market cap | 18-25 |
| Earnings, estimates, analysts, transcripts | 26-40 |
| Corporate and regulatory | 41-56 |
| Breadth (UCT / US / NYSE / Nasdaq, live, intraday, V2, history) | 57-74 |
| Market Indicators, sentiment, regime | 75-78 |
| Options flow, positioning, volatility | 79-102 |
| COT | 103-105 |
| Rates, macro, calendars | 106-112 |
| News, text, Wire, Brain, knowledge | 113-127 |
| Screener, scans, saved screens | 128-133 |
| RS, themes, sectors, industries, groups, lists | 134-148 |
| Stock and market studies (setups, stats, seasonality, MKTH, ratings) | 149-162 |

---

## 1. Prices, bars, reference

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Calculations | Access (route / service) | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Equity daily / weekly / monthly bars | Massive (+ FMP / yfinance fallback; yfinance graft before 2003-09-10, `bars_fetch.py:2104`) → `<DATA_DIR>/bars.db` (`bars_sqlite.py:22`), hot tier, disk JSON cache; served by **web + bars-api** (`api/bars_api_main.py`) | t,o,h,l,c,v + provenance | Daily from 2003-09-10 (Massive) and earlier via yfinance; up to 20k bars | EOD (completed); today's developing bar is live | sanitize (splits), rollups, reconciliation, quarantine | `GET /api/bars/{t}` `routers/bars.py:744`, `/api/bars-history/{t}` :2318; `serve_bars` :1187 | T-03/04 LA-disp; pre-2003 T-71 X | **P**: `bars.daily` A-vis (`kinds.py:146`): one symbol, completed sessions, 1-500 bars, D/W/M; no daily change field (`bars_daily.py:270` W/M only), no multi-symbol |
| 2 | Intraday bars 1/5/15/30/60m | same store + ffseed; 1m full-universe 5 sessions (`ffseed_onemin.py:22`) | as 1 | 5 sessions (1m long tail) to deeper for active set | live / delayed | 60m ET bucket | `/api/bars/{t}?tf=` | T-03/04 | N(none): MD-1 lists `bars.intraday` as unbuilt (`MD-1 §4 table`) |
| 3 | Live quotes / snapshot | Massive snapshot (`massive.py:552,1888`) | last, change, session stamps | n/a | live; 15-min delayed fallback (`massive.py:287`) | n/a | `/api/live-prices` `routers/live_prices.py:754`, `/api/snapshot` `routers/snapshot.py:23` | T-01 LA-disp | **A-vis** `quote`, `quotes` (≤50) `kinds.py:133-145` |
| 4 | Price / bar / quote streams, developing candle | Finnhub ticks, Massive AM/A/T → bar_broadcaster, quote_hub, realtime_candle | ticks, bars | session | live | candle building | `routers/stream.py:433,770`, `quote_stream.py:105`, `massive_stream_router.py` | Finnhub no row (U) | N(none) |
| 5 | Time & sales | Massive T.* (`time_and_sales.py`), in memory, dark `TIME_AND_SALES_ENABLED` | prints | session | live | — | `routers/time_and_sales.py:64` | equity_trades LA-disp | N(none) |
| 6 | R2 packs (barspack, intradaypack, todaypack, ffseed) | worker builders (`worker_main.py:1315-1340`) → R2 | shards of bars | newest N | nightly / intraday | — | `routers/barspack_router.py:59-97`, `intradaypack_router.py:44` | as 1 | N(none) (browser cache artifacts) |
| 7 | Cash index bars (SPX, NDX, VIX, RUT, DJX, XSP, XND) | FMP primary, yfinance fallback (`api/index_bars.py`) → `<DATA_DIR>/index_bars_cache/` | OHLC | multi-year | daily + intraday holes | repair sidecars | via `/api/bars` | FMP indices LA-disp (T-40); Yahoo X | N(off): `index.quote` always declines, no licensed source wired (`index_quote.py:32`) |
| 8 | Crypto bars / quote (BTCUSD) | FMP (`api/crypto_bars.py`), dark `CRYPTO_BARS_ENABLED` | OHLC | — | daily | — | `routers/crypto.py:100-108` | no FMP crypto row (U) | N(off) `crypto.quote` declines |
| 9 | Delisted registry and bars | Massive delisted (about 2003 on) + imported CSVs (`delisted_registry.py:132,166`) | meta + bars | 2003 on (earlier from CSVs) | static | — | `routers/delisted.py:35,42` | — | N(none) (bars.daily only if rows are held) |
| 10 | Per-stock splits and dividends | Massive reference (`reference_corp_actions.py:336`) → `chart_markers/<T>.json` | split ratio, ex-date, cash | splits about 45 y, dividends 5 y | on chart open | split adjust | `/api/research/corporate-actions/{t}` `routers/corporate_actions.py:32` | T-07 LA-disp | **P** `stock.corporateActions` A-iso (`kinds.py:613`); "not held" if never opened |
| 11 | Dividend / split calendar (forward, market) | `dividends_calendar.py:113`, `dividends_market.py` | ex / pay dates | forward weeks | daily | — | `/api/calendar/dividends` `calendar.py:2989`, `/api/research/market-dividends` | T-07 | **A-iso** `calendar.dividends` (`kinds.py:636`) |
| 12 | Ticker meta / company profile | yfinance → FMP → Finnhub (`ticker_meta.py:329`), disk 24 h | name, sector, industry, description | current | 24 h | — | `routers/ticker_meta.py:16-66` | mixed | N(none) |
| 13 | Symbol index, search, entity master, ticker types | Massive reference (`ticker_search_index.py`), `api/ticker_types.py`, `entity_master/` | symbol, name, type | current | periodic | resolution | `/api/ticker-search` `routers/ticker_search.py:293`, `/api/entity/resolve` | T-07 | **P** `instrument.resolve` A-vis (`kinds.py:126`): symbols only, no profile |
| 14 | Index constituents and ETF holdings (FMP) | `index_constituents.py`, `etf_holdings.py:48` | members, weights | current | daily TTL | — | `routers/etf.py:39-55` | FMP LA-disp | N(none) |
| 15 | Index changes (S&P 500, NDX, Dow adds / removes) | FMP (`index_changes.py:146`) | date, add, remove | years | periodic | — | `/api/research/index-changes` `routers/index_changes.py:35` | T-39 | **P** `company.deals` A-iso (one stock); `market.deals` N(off) |
| 16 | Single-stock ETFs, ETF look-through exposure | Finviz → `/data/single_stock_etfs.db`; FMP exposure (dark `ETF_EXPOSURE_ENABLED`) | underlying, leverage; weights | current | daily | — | `routers/etf.py:55`, `single_stock_etfs` :56 | Finviz LA | N(none) |
| 17 | Last-session close / volume / dollar volume (grouped daily) | Massive grouped daily (`uct_agent/session_stats.py`) | close, vol, $vol | last session | EOD | — | `POST /api/agent/session-stats` `routers/uct_agent.py:924` | T-03 | **P**: an Agent route (≤10k symbols) used by screen measures, not a kind |

## 2. Fundamentals and market cap

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Calculations | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|---|
| 18 | Financial statements | FMP first, Yahoo only if FMP has none (`financial_statements.py:687`) | income / balance / cash-flow lines, TTM | 24 q / 12 y | periodic | TTM | `/api/fundamentals-statements/{t}` `routers/fundamentals.py:515` | T-33 LA-disp; AI T-44 U | **A-vis** `fundamentals` (`kinds.py:173`): one symbol; no ratios, no filed dates |
| 19 | Fundamental metrics, ratios, peers | yfinance (`fundamentals.py:167`) | ratios | current | cached | peer compare | `/api/fundamentals/{t}` :454 | Yahoo X | N(none) |
| 20 | Annual financials + forward estimates | FMP / yfinance (`annual_financials.py:259`) | rev, EPS, est | about 5 y forward | periodic | YoY, revision markers | inside the earnings table | T-33/34 | N(none) |
| 21 | Fundamentals PIT (V5) | SEC XBRL → worker SQLite + R2 (`fundamentals_pit/store.py`, `v5_prod.py`, `catalog.py`) | revenue/eps/fcf TTM, margins, roe, shares, pe/ps/pb (as known at T) | multi-year, 3,665 tickers measured | filing-driven | PIT composition | `/api/fundamentals/pit/catalog`, `/pit/series/{s}` `routers/fundamentals_pit.py:40,50` (dark `FUNDAMENTALS_PIT_ENABLED`) | T-83 A | N(none) |
| 22 | Market cap PIT (MCAP_V1) | V5 shares × price → private R2 (`services/marketcap/`) | company / security market cap, gaps | multi-year | — | — | `routers/marketcap_pit.py:120-133` (dark `MCAP_PIT_ENABLED`; "not deployed", `docs/marketcap/PRODUCTION-LIFECYCLE.md:3`) | A (SEC) + bars | N(none) |
| 23 | Current market cap | Massive (`massive.get_market_cap` :1328) → screener row | market_cap | today | nightly build | — | screener field | T-07 | **A-vis** via `screen.run` filter / sort |
| 24 | Revenue segments | FMP (`revenue_segments.py:182`) | product / region shares | annual + quarterly | periodic | shares | `routers/revenue_segments.py:34` | vendor list, no AI row | **A-iso** `company.segments` (`kinds.py:881`) |
| 25 | Stock brief (YTD stats + AI profile) | bars + `/data/stock_brief.db` | YTD, last 4 q, profile | — | cached | — | `routers/stock_brief.py:34` | mixed | N(none) |

## 3. Earnings, estimates, analysts, transcripts

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Calculations | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|---|
| 26 | Earnings table (reported + next report) | `earnings_table.py:702` over earnings_estimates, snapshot store | actual vs est by quarter, next_report | about 2-3 y | SWR; 5 min near a report | surprise | `/api/fundamentals/earnings-table` `fundamentals.py:226` | T-35/36 | **A-vis** `earnings` (`kinds.py:181`); reported rows have no dates |
| 27 | Earnings calendar (week / month) | wire_data, EarningsWhispers, Finviz, Finnhub (`routers/calendar.py:1-14`) | date, session, est | forward / back weeks | daily | audit grade | `/api/calendar` :2176, `/month` :2010 | mixed / U legs | **P**: only one day's reporters via `earnings.season` (A-iso) |
| 28 | Screener earnings dates | FMP calendar, 84-day window → `screener_earnings_dates.json` (`screener/earnings_dates.py`) | next_earnings_date, days_to_earnings, earnings_session | forward 84 d | nightly | days_to (`snapshot_builder.py:1124`) | screener fields (`filters.py:996-1002`) | FMP LA-disp | **A-vis** via `screen.run` (not hidden) |
| 29 | Consensus, beat history, price targets (Finnhub) | `earnings_estimates.py:136` | EPS est, beats, PT | — | 6 h | — | `/api/earnings/intel/{t}` `earnings.py:346` | Finnhub U | N(none) |
| 30 | Earnings intel (unified quarters) | `earnings_intel.py:788,851` | reported + forward | — | snapshot, 45-day limit | — | feeds 34 | mixed | N(none) |
| 31 | Estimate history (own snapshots) | FMP daily snapshots → `estimate_history.db` | consensus EPS / rev per day | from first snapshot | weekday evenings | revisions | `/api/research/estimate-history/{s}` `research_cov.py:78` | T-34 | **A-iso** `estimates.history` (`kinds.py:859`) |
| 32 | Estimate revision breadth by sector | `estimate_revisions.py` | up / down 7 / 30 d | as 31 | daily | breadth | `research_cov.py:83` | T-34 | **A-iso** `estimates.revisionBreadth` (`kinds.py:807`) |
| 33 | Earnings reactions (week movers EMOV; per-stock ERX) | bars + calendar (`earnings_reaction*.py`) | reaction %, gap, drift, 8 q | 8 quarters | daily | run-in, gap, drift | `/api/research/earnings-reaction/{s}` `research_depth.py:81`, `/api/calendar/reactions` | mixed | **P** `earnings.reactions` A-iso (week only) |
| 34 | Earnings season, by-sector beat / miss | `earnings_season.py`, `sector_earnings_calc.py` | reporters, implied, results | season | daily | beat rates | `/api/calendar/earnings-season` :4015, `/api/research/sector-earnings` `group_stats.py:69` | mixed | **A-iso** `earnings.season`, `earnings.seasonBySector` (`kinds.py:414,796`) |
| 35 | Analyst grades / consensus / targets | FMP (`analyst_grades.py:293`) | grades, PT consensus | years | daily | — | `/api/research/analyst-ratings/{s}` `research.py:410` | T-34 LA-disp | **A-iso** `analyst.ratings` (`kinds.py:871`) |
| 36 | Analyst actions from the wire (UPDG) | Morning Wire + FMP (`analyst_history.py`) | up / downgrades, PT changes | days | daily 07:35 ET | — | wire | T-45 U for TheFly-origin | **A-iso** `analyst.actions` (`kinds.py:277`) |
| 37 | Broker estimate dispersion | FMP (`broker_estimates.py`) | mean / high / low / count | forward | periodic | dispersion | `/api/research/broker-estimates/{s}` `research_depth.py:173` | T-34 | N(none) |
| 38 | Implied / expected move into earnings | Massive chain ATM straddle (`implied_move.py:515`) + `/data/implied_moves.db` (`implied_store.py:86`) | straddle $, % | from capture start + backfill | nightly before the report | implied vs actual | `/api/research/expected-move/{s}` `expected_move.py:39`, `/api/calendar/implied-moves` | options LA-disp | **A-iso** `earnings.expectedMove` (`kinds.py:348`) |
| 39 | Earnings-call transcripts (full text) | FMP / AlphaVantage / Finnhub (`fmp_transcripts.py:192`) | verbatim text | multi-year | per quarter | Claude recap | `/api/earnings/transcript/{t}` `earnings_intel.py:282` | T-43 held R / U (ESC-11) | N(none) |
| 40 | Transcript index, call search, call themes | `/data/transcript_index.db` (`transcript_index.py:172`), `call_themes.json` | excerpts, phrases | indexed issuers | per quarter | phrase trends | `/api/earnings/transcript-search` :534, `/call-themes` :592 | T-43 | N(off): `earnings.callSearch` / `callThemes` registered, kept dark (RESUME.md:13-14) |

## 4. Corporate and regulatory

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|
| 41 | Recent SEC filings per ticker + EFTS full text | EDGAR (`sec_filings.py`) | form, date, url | recent | on request | `/api/filings/{t}` `filings.py:22,55` | T-83 A | N(none) |
| 42 | SEC filings feed (FEED) | EDGAR Atom + submissions (`filings_feed.py`) | form, items, accepted time | recent | minutes | `/api/research/filings-feed[/{s}]` `research_cov.py:92,98` | T-83 A | N(off) `filings.feed` (`kinds.py:1006`, wave 14) |
| 43 | Filing section search (10-K 1A / 7, MD&A) | FTS5 `/data/filing_search.db` | sections | newest 10-K / Q | periodic | `/api/research/filing-search` `research_depth.py:59` | T-83 | N(none) |
| 44 | Insider trades per ticker | FMP → Finnhub (`insider.py`) | insider, txn, shares, $ | years | daily | `/api/insider/{t}` `routers/insider.py:55` | T-39 | N(none) |
| 45 | Market insider buying + SEC clusters (INS) | FMP feed + SEC Form 4 clusters (`insider_clusters_sec.py`) | buys, clusters ≥3 / 10 bd | 30-day keep | daily / nightly | `/api/insider/feed`, `/clusters` | T-39 / T-99 (no AI lane) | N(off) `insider.market` (`kinds.py:919`) |
| 46 | 13F institutional holdings + SEC 13(f) list | FMP / Yahoo; SEC list (`institutional_holdings.py`, `sec_13f_list.py`) | holders, shares | quarterly | quarterly | `/api/ownership/{s}` `analyst.py:61` | T-39 / A | N(none) |
| 47 | N-PORT fund holders | SEC N-PORT zips (`fund_holders_nport.py`) | fund, shares | quarterly | quarterly | OWN panel (`research.py`) | T-101..104 (no AI lane) | **A-iso** `ownership.funds` (`kinds.py:753`) |
| 48 | Congressional trades | FMP (`congress_trades.py`) | member, side, range, dates | years | daily | `/api/research/congress-trades/{s}` :41 | T-39/44; 5 U.S.C. 13107 | N(off) `congress.trades` (registered, not in prod list) |
| 49 | Public records (contracts, trials, FDA, lobbying) | USAspending, ClinicalTrials, openFDA, LDA (`public_records.py:570`) | per company | 12-24 mo | nightly prewarm (dark) | `/api/research/public-records/{t}` :35 | T-100..103 A | **A-iso** `company.publicRecords` (`kinds.py:741`) |
| 50 | Fails to deliver | SEC CNS (`ftd_dataset.py`) → `/data/ftd.db` | qty, price | 6 mo | twice monthly, lagged | `/api/research/ftd/{s}` `research_depth.py:109` | T-83 | **A-iso** `stock.failsToDeliver` (`kinds.py:891`) |
| 51 | Short interest + daily short volume | Massive FINRA (`short_data.py`) + yfinance / Finviz | SI, days to cover, short vol | SI from 2017-12-29 | twice monthly / daily | `/api/research/short-data/{t}` `short_data.py:30`, `/short-interest-list` :45 | T-93/94 LA-disp | **A-iso** `short.interest`, `short.list` (`kinds.py:455,467`) |
| 52 | Dilution watch | SEC submissions (`dilution_watch.py`) | S-3 / 424B / S-8 / 8-K 3.02 | 3 y | memory + disk | `/api/research/dilution-watch/{t}` :31 | T-96 A | **A-iso** `dilution.watch` (`kinds.py:597`) |
| 53 | IPO calendar | Finnhub + FMP (`ipo_calendar.py`) | date, price range | forward | daily | `/api/calendar/ipos` `calendar.py:2951` | FMP ipo U | **A-iso** `calendar.ipos` (`kinds.py:625`) |
| 54 | IPO lockups | listing date + LOCKUP_DAYS (`ipo_lockups.py`) | est unlock | forward | daily | `/api/scans/ipo-lockups` `scans.py:100` | vendor + bars | **A-iso** `ipo.lockups` (`kinds.py:831`) |
| 55 | Mergers and acquisitions | FMP (`mergers.py`) | parties, filing | years | periodic | `/api/research/mergers` `mergers.py:35` | T-39/44 | **P** `company.deals` A-iso; `market.deals` N(off) |
| 56 | EDGAR ownership direct (Form 4 / 13F) | EDGAR (`edgar_ownership.py`), dark `EDGAR_OWNERSHIP_ENABLED` | — | — | — | — | A | N(none) |

## 5. Breadth

Licensing for this family: derived breadth T-11 is LA-disp (ESC-03 answered 2026-11-22). The yfinance-built EOD row is T-75 (X, risk accepted D-004). Composites are T-12 R. AI is T-14. Owner policy ADR-005 applies: breadth values never reach the model (`docs/agent/program/decisions/ADR-005-model-isolation.md:6-19`).

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Calculations | Access | Agent |
|---|---|---|---|---|---|---|---|---|
| 57 | UCT Breadth Monitor daily row (UCT universe) | PC collector push (`routers/breadth_monitor.py:1742`) + server EOD re-source (`breadth_eod_source.py`) → `breadth_monitor.db` `breadth_snapshots` (`breadth_monitor.py:41`) | pct_above_{5..200}sma, 20ema, up/down 4%, 25%/qtr, 50%/mo, NH/NL, ratios, A/D, stage2/4, breadth_score, uct_exposure, mcclellan, sp500/qqq close, vix/vxn, sentiment, dist days | collector from 2026-01-02; reconstructions earlier; authority eras in `breadth_authority.py:1-25` | EOD about 16:15-16:30 ET | rolling metrics (`get_history` :490), shading, score components | `GET /api/breadth-monitor` :788, `/latest` :1734, `/{date}/drill/{metric}` :1852, `/series` :1115 (flagged) | **P**: only 52-week name lists via `highsLows.yearly` (A-iso, `yearly_highs_lows.py:150`); the UCT universe is refused (`capabilities/breadth.js:25`) |
| 58 | Canonical daily breadth series, US / NYSE / Nasdaq (US V2 + Exchange V1 authorities) | `breadth_daily_ohlc.db` (`breadth_daily_ohlc.py:42`); frozen V2 replica + `live_replica.db` (`breadth_authority.py:47,168`); `breadth_exchange_authority.py` AUTHORITY.json; produced by **breadth-v2-runner** (`api/breadth_v2_producer_main.py`, `breadth_v2_producer.py`, exchange runner / publish / retention / vintage archive) | date, metric, o/h/l/c, source | US and Nasdaq from 2008-01-02, NYSE from 2009-06-11 | finalized on the evening of D+1 (watermark) | NH/NL overlay, SMA20 / 150 extras | `/api/bars/{breadth pseudo-ticker}` (`routers/bars.py` about :1513 → `breadth_symbols.build_breadth_bars` :1335) | **P** (A-iso): `breadth.show` / `breadth.history` via `/api/agent/breadth` (`uct_agent.py:957`), `/history` (:1029); 26 `SLICE1_METRICS` only (`market_intel/breadth_reads.py:34`); finalized only |
| 59 | Live intraday UCT breadth | Massive snapshot every about 55 s, anchored (`breadth_live.py:1441`) | as 57 | session | live | reconcile | `/api/breadth-monitor/live` :1392 | **P** (52-week lists only, A-iso) |
| 60 | Live / provisional US-NYSE-Nasdaq + current-reading contract | `breadth_live_universes.py` + `breadth_current.py:272` | value, status intraday / provisional / finalized, label, observed_at | session | live (≤300 s current) | tiering rules (`breadth_current.py:41-60`) | push-secret `/api/breadth-monitor/current` :1625 | **A-iso** `breadth.current` (`kinds.py:226`); `breadth_now` overlay behind `AGENT_BREADTH_CURRENT` |
| 61 | Intraday session path | `breadth_intraday.db` (`breadth_intraday.py:79`) | samples of PATH_METRICS | 7 days | about 55 s | — | `/api/breadth-monitor/session-path/{d}` :1511 | N(none) |
| 62 | Intraday-basis new highs / lows | Massive grouped h/l (`breadth_nhnl_intraday.py:804`) → JSON + R2 | NH/NL 52w / 20d per universe | history | daily (basis flag defaults "close") | WSJ convention | push-secret `/nhnl-intraday` :213 | **P** (finalized only, via 58) |
| 63 | HOD / LOD session scanner | Massive snapshot (`nhnl_live.py:579`), dark `NHNL_SCANNER_ENABLED` | sym, pct, count, dir | session | live | — | `/api/nhnl/live` `routers/nhnl.py:68` | **A-iso** `highsLows.session` (`kinds.py:285`) |
| 64 | UCT PIT breadth history 2008-2025 | `breadth_uct_pit.py:50` → JSON + R2 | UCT metrics | 2008-2025 | static | overlay | inside 57 | N(none) |
| 65 | Universe extras (Up Vol, HVC, >7×ATR) | `breadth_universe_extras.py:94` | 3 metrics | 2008 on | nightly | — | inside the monitor | N(none) |
| 66 | MA extras (% above 20 / 150 SMA) | `breadth_ma_extra.py` | 2 metrics | history | nightly | — | inside 58 | **A-iso** (in SLICE1_METRICS) |
| 67 | Per-universe Monitor rows | `breadth_universe_monitor.db` (`:119,290`) | metrics JSON | history | nightly | — | `/api/breadth-monitor?universe=` | N(none) (values reachable via 58) |
| 68 | Breadth pack (about 173 series) | `breadth_pack.py:88` (in-process) | daily bars | newest PACK_BARS | background | — | `/api/breadthpack/*` `breadthpack_router.py:16-36` | N(none) |
| 69 | Sentiment history (AAII, NAAIM, Cboe put/call, CNN F&G) + fills | `breadth_sentiment_history.db` (`:49,175`); `breadth_aaii.py`, `breadth_naaim.py`, `breadth_putcall_backfill.py` | weekly / daily keys | AAII 1987, NAAIM 2006, P/C 2003, CNN about 2011 | weekly / daily | forward fill | overlaid in 57 | ("unregistered","sentiment") LA-disp 11-28 | N(none): "SENT gets no kind" (`kinds.py:78`) |
| 70 | External breadth references (WSJ, StockCharts) | `breadth_external.db` | A/D, NH/NL, $NYSI… | daily | daily | drift checks | push-secret only; "NEVER SHOWN TO MEMBERS" | N(none) |
| 71 | Breadth analogues ("days like today") | `breadth_analogues.py:162` over 500 sessions of 57; 16 weighted features; fwd S&P 5/10/20/60 | similarity, fwd returns | 500 sessions | 6 h held | z-score weighted Euclidean | `/api/breadth-monitor/analogues` :1274 | N(off) `market.analogs` (`kinds.py:970`). Discrepancy: `agentProdKinds.test.js:21-32` and RESUME.md still list it as armed; the PL brief says it is off |
| 72 | Breadth reading percentile + SPY forward moves | `breadth_reading.py:407` | percentile, shade, SPY +5/+20/+60 after similar readings, baseline | 2008 on | on request, LRU | percentile, conditional forward returns | `/api/breadth-monitor/reading` :1287 | N(none) |
| 73 | Pine breadth supply | `pine_breadth.py` | USI: series | history | — | — | `/api/pine/breadth/{s}` `routers/pine_breadth.py:29` (dark) | N(none) |
| 74 | Engine breadth (Morning Wire push) | `/data/wire_data.json` (`engine.py:459`) | pct above MAs, NH/NL, score, dist days, phase | latest | 07:35 ET | — | `/api/breadth` `routers/engine_data.py:85` | N(none) for UCT Agent. It is model-visible in Compass / AI Search tools (`coach_chat_tools.py:1831`, `ai_search_agent.py:40`), outside the UCT Agent |

## 6. Market Indicators, sentiment, regime

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Agent |
|---|---|---|---|---|---|---|---|
| 75 | Breadth-derived indicators (McClellan MCO / MCS, A/D line, ZBT, ADR / ADP / RHP / HLI; NYMO / NYSI / NAMO…) | `market_indicators/producers.py:241,312`, `mcclellan.py`, registry `:281-564` | daily series | from 2008 (per 58) | EOD | `/api/market-indicators` `routers/market_indicators.py:59,124`; bars via `/api/bars` | N(none) |
| 76 | Cboe volatility indices (VIX 1990, SKEW, VVIX, VIX3M / 6M / 9D, VXN, RVX) | `cboe_store.py:225` → `cboe_indices.db` | daily close | from 1990 to 2011, per series | daily | registry `:706-757` | N(none) (`index.quote` covers VIX but declines) |
| 77 | Market regime (5 regimes, bands) | `voice_regime_classifier.py:292` over engine breadth + VIX; TTL 15 min | regime, confidence, reasons | current | 15 min | `/api/regime` `routers/regime.py:50` | **P** `market.regime` A-iso (`kinds.py:543`): drops exposure and VIX |
| 78 | UCT Exposure Rating + model backfill | wire push; `breadth_uct_exposure_model.py:99` | exposure | published from 2026-08-22; model from 2003 | daily | in 57 | N(none) (T-12 composite R) |

## 7. Options flow, positioning, volatility

Licensing for this family: Massive option_chains, option_trades, open_interest, equity_trades and options_analytics are LA-disp since 2026-11-28 (`provider_licensing_class.py:271-292`). AI use is T-14 / N-16.

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Agent |
|---|---|---|---|---|---|---|---|
| 79 | Options flow tape | Massive OPRA WS (`api/massive_ws_worker.py`) + T+1 flat files → `/data/flow.db` on **flow-worker** (`flow_db.py:14,213`); web proxies it | symbol, side, call/put, strike, exp, premium, IV, OI, sweep / block, color | 90 days (prune unarmed) | live, healed T+1 | `/api/flow/data` `flow_router.py:2303`, `/ticker/{s}` :584, `/api/live/massive/*` | N(none) |
| 80 | Flow derivatives (top conviction, per-strike exposure history, print explainer, weekly conviction) | `flow_summary.py:475`, `flow_exposure_history.py:440`, `flow_explain.py:664`, `weekly_flow.py` | net premium, dealer gamma | session to days | intraday / daily | as cited | N(none) |
| 81 | Live flow alerts (legacy) + Notable Flow | `live_alerts_db.py:318`, `notable_alerts.db` | alerts | — | live | `/api/live/alerts/*` `liveflow_router.py:33,81` | N(none) |
| 82 | Top flow picks + Flow Record scoreboard | `/data/top_flow_picks.json` (`top_flow_tracker.py:43,342`), `flow_scoreboard.py:256` | picks, daily price / OI, hit rates | since tracker start | EOD | `/api/top-flow/history` `top_flow_router.py:83`, `/api/flow-scoreboard` :375 | **A-iso** `flow.topPicks`, `flow.record` (`kinds.py:378,389`) |
| 83 | Cream of the crop, flow board, repeat-hit contracts (ACCUM) | flow-worker (`live_massive_router.py:5074,7691,5476,4168`) | — | session | intraday | as cited | N(none) |
| 84 | Dark pool prints, aggregates, records | Massive off-exchange ≥$4M → `/data/darkpool.db` (`darkpool_db.py:20,24`), `darkpool_records.py`, `darkpool_aggregator.py:782` | ticker, notional, % of avg, zones | about 120 d; records forever | nightly + intraday preview | `/api/darkpool/*` `darkpool_router.py:193-697` | **P** `levels.darkpool` A-iso (levels only) |
| 85 | Confluence board (dark pool × LEAP flow) | `confluence_screen.py:264` | dpn, accDist, net, leap share, status | 30 d | 30 min refresh | `/api/confluence` `main.py:13126` | **A-iso** `confluence.board` (`kinds.py:340`) |
| 86 | GEX (gamma exposure) | Massive chain, 60 s cache (`gex_massive.py`, `gex_service.py:355`) | per strike GEX, walls, zero gamma | today | live on request | `/api/gex/data` `gex_router.py:12`, `/api/signature/gex-walls` | **P** `levels.gamma` A-iso (walls only) |
| 87 | Dealer positioning (flow-attributed) | flow.db `dealer_positioning` (`dealer_positioning.py:47,264`) | est customer net, ΔOI | daily | daily | `/api/options/positioning/{s}/dealer-short` `options_analytics.py:137` | N(none) |
| 88 | OI snapshots (contract OI; OCC-accurate OI Massive) | flow.db `contract_oi_snapshots` (`oi_snapshots.py:57,753`); `oi_massive.db` (`oi_massive_snapshots.py:53,214`) | contract, date, OI, ΔOI | 90 d / 10 d | 05:30 / 07:00 ET | `/api/oi-snapshot/*` `oi_snapshot_router.py:103,128` | N(none) |
| 89 | Options universe log (every contract daily) | Massive universe snapshot at 16:30 by **terminal-next-monitor** (`api/terminal_next_monitor_main.py:299`; `options_universe_log.py:249`) → R2 `options_log/` | strike, exp, OI, IV, greeks, ATM IV, straddle | from 2026-09-30, forward only | EOD | feeds 90-93 | N(none) directly |
| 90 | IV history, IV rank, implied vs realized | options log summaries (`research/iv_history.py:576`) | atm_iv, rank (252) | from 2026-09-30 | EOD | `/api/research/iv-history/{s}` `routers/iv_history.py:54` | **A-iso** `options.ivHistory` (`kinds.py:586`) |
| 91 | IV rank leaders (rich / cheap) | `iv_rank_leaders.py:503,536` | leaders | — | 20:45 ET | `/api/options-screener/iv-rank` `options_screener.py:87` | **A-iso** `options.ivRankLeaders` (`kinds.py:819`) |
| 92 | Options screener, unusual volume, IV percentile, OI change | options-log screen files (`oi_change.py:367`, `oi_market.py`) | — | — | EOD | `/api/options-screener/*` `options_screener.py:72-109` | **P** `options.oiChange` A-iso (one stock) |
| 93 | Straddle history, daily implied move, IV crush (OHIS) | options log (`log_history.py:83,110,173`) | straddle $ and %, implied vs actual | from 2026-09-30 | EOD | `/api/research/options-history/{s}/*` `options_analytics.py:210-224` | N(off) `options.straddleHistory` (wave 14) |
| 94 | Positioning analytics (levels, max pain, heatmaps, NOPE) | live over the chain (`options_analytics/positioning.py`) | walls, max pain | today | live (1-min hold) | `/api/options/positioning/{s}/*` `options_analytics.py:97-137` | N(off) `options.positioning` (wave 14) |
| 95 | Vol analytics and surface (term structure, VRP, RR / BF) | `options_analytics/vol.py`, `vol_surface.py` | IV by tenor | today | live | `/api/options/vol/{s}/*` `options_analytics.py:162-368` | N(none) |
| 96 | Options chain (OMON) | Massive `/v3/snapshot/options` (`polygon_options.py:248`) | chain | today | live | `/api/research/options/{s}/chain` `options_chain.py:97` | N(none) (by design) |
| 97 | Options strategy screens (STRS, sizzle, multi-leg) | `options_analytics.py:287-542` | — | today | live / EOD | as cited | N(none) |
| 98 | Market Tide (live) | flow tape (`market_tide.py:258`), dark | net call / put premium per minute | session | intraday | `/api/options/market-tide` `options_analytics.py:42` | N(none) |
| 99 | Market Tide history | `market_tide_history.db` (`tide_history.py:70,265`) | per session totals | from first capture | after close | `/api/options/market-tide/history` :55 | **A-iso** `options.tideHistory` (`kinds.py:505`) |
| 100 | Options backtest dataset (historical aggs, NBBO) | Massive (`options_backtest.py:107`) | — | vendor history | job | `POST /api/research/options/{s}/backtest` `options_chain.py:123` | N(none) |
| 101 | Unusual Whales | `api/uw_service.py`, `uw_live_flow.py` (called from `schwab_router.py:83,843` only) | — | — | — | — | no register row (ESC-22/24) | N(none) |
| 102 | Signature signal ledger, RS envelopes | `signal_ledger.db`, `rs_envelopes.db` (`signature/ledger.py:62`) | — | — | — | `/api/signature/flow-breakout` `signature.py:1066` | N(none) |

## 8. COT

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|
| 103 | COT legacy | CFTC zips → `/data/cot.db` (`cot_service.py:37,703`) | large spec / commercial / small net, OI | 10 y, about 62 markets | weekly (Tuesday data, published Friday) | `/api/cot/{symbol}` `routers/cot.py:234` | T-82 **A** | **A-vis** `cot.positioning` (`kinds.py:266`), raw rows; COT index computed in the browser (`cotRead.js`) |
| 104 | COT finer (TFF / disaggregated) | `cot_finer.py:415` | by trader class, concentration | 10 y | weekly | `/api/cot/{s}/breakdown` :220 | T-105 A | **A-iso** `cot.byTrader` (`kinds.py:842`) |
| 105 | COT weekly narratives (LLM, grounded) | `cot_narrative.py` → `cot_narratives` | text | weekly | weekly | `/api/cot/{s}/narratives` :155 | A | N(none) |

## 9. Rates, macro, calendars

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|
| 106 | Treasury par yields | Treasury XML → `/data/treasury_yields/` (`treasury_yields.py:215,744`) | 1M-30Y, Δbp, 10s2s / 10s3m | 5 y | EOD | `/api/research/treasury-yields` `routers/treasury_yields.py:39` | T-95 A | **A-iso** `rates.treasury` (`kinds.py:526`) |
| 107 | Real yields + breakevens | Treasury (`treasury_real_yields.py:124,171`) | 5-30Y real, BE | 5 y | EOD | `real` block of 106 | no row | **A-iso** `rates.realYields` (`kinds.py:666`) |
| 108 | Treasury auctions | Fiscal Data (`treasury_auctions.py:342`) | upcoming, results, bid-to-cover | 45 d results | weekday evenings | `/api/research/treasury-auctions` :35 | no row | **A-iso** `rates.auctions` (`kinds.py:655`) |
| 109 | Fed watch (statements redline, speeches, SEP, EFFR, headlines) | Fed / NYFed RSS + TXN + econ (`fed_watch.py:1112`) | blocks | rolling | 10 min weekdays | `/api/research/fed-watch` :37 | T-97/98 A; headlines no row | N(off) `fed.watch` (kept dark, RESUME.md:15) |
| 110 | Economic series (237 in registry, 141 enabled: CPI, PCE, NFP, GDP, M2, Fed balance sheet, TGA, RRP, SOFR, EIA oil, net liquidity) | separate **econ service** (`api/econ_main.py`, `railway.econ.json`; not in CLAUDE.md's seven) → `econ.db` + R2 artifacts; web reads artifacts (`econ/serving.py`), dark `ECON_ENABLED` | symbol, period, value, vintage, release | full history with PIT vintages | per agency release | `/api/econ/series/{s}` `routers/econ.py:77`, `/latest` :93 | `econ/licensing.py` rail | N(off) `econ.latest`, `market.liquidity`, `market.oil` (wave 13) |
| 111 | Economic calendar | FMP + ForexFactory (`econ_calendar_fmp.py`; `calendar.py:2135,2495`) | event, est, actual | weeks | daily | inside `/api/calendar` | T-37 LA; FF U | N(none) |
| 112 | Market / session calendar | `market_calendar.json` (`session_calendar.py`, `nyse_calendar.py`) | sessions, half days | 2000-2028 | static | `/api/market-calendar` `routers/market_calendar.py:187` | — | N(none) (used internally, `marketdata/sessions.py`) |

## 10. News, text, Morning Wire, Brain, knowledge

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Licensing | Agent |
|---|---|---|---|---|---|---|---|---|
| 113 | Company news store | FMP / SEC / X adapters → `/data/company_news.db` (`news/store.py:29,349`) | headline, source, published_at, tickers, sentiment | direct relevance forever; related 730 d | intraday ingest | `/api/company-news/{s}` `company_news.py:88` | T-38 LA; SEC A; X R | **A-vis** `news.company` (`kinds.py:188`), no body text |
| 114 | Market news, RSS, Polygon news | `news_aggregator.py`, `polygon_news.py` | headlines | — | intraday | `/api/news` `routers/news.py:7` | RSS U (T-92) | N(none) |
| 115 | Trade Exchange News wire | webhook → separate receiver service (`services/trade_exchange_news_receiver`) → `/data/trade_exchange_news.db` | headlines | permanent | live SSE | `/api/trade-exchange-news/recent` :173, `/stream` :406 | no register row | N(none) |
| 116 | Curated tweets | twitterapi.io → `/data/tweets.db` | tweets, tickers | 7 d | about 2 min | `/api/tweets/*` `routers/tweets.py:43-64` | T-62/63 R; AI T-65 U | N(none) |
| 117 | Discord buzz, social polarity | `/data/buzz.db` (`buzz_store.py:46`) | mention counts, polarity | — | live | — | T-84 A (counts) | N(none) |
| 118 | Reddit / TheFly / Stocktwits | dormant / removed | — | — | — | — | T-68/69/70 | N(none) |
| 119 | Catalyst engine board | RSS + tweets + Perplexity + Claude → `/data/catalysts.db` (`catalyst/store.py:24`) | type, tag, grade, gap, write-up, headlines | history | daily + refresh | `/api/catalysts/today` `routers/catalysts.py:104`, `/history/{s}` :188 | T-64/65/89 | N(off) `catalysts.board` (kept dark, RESUME.md:16) |
| 120 | Significant catalysts widget | `/data/news_catalysts.db` (`significant_catalysts.py`) | AI per period | — | — | `/api/news-catalysts/{s}` :38 | — | N(none) |
| 121 | Morning Wire (rundown, archive, intraday update) | owner-PC engine push → `/data/wire_data.json`; `wire_archive.py` | rundown, analyst actions, UCT 20, themes | archive kept | 07:35 ET | `/api/rundown` `engine_data.py:168`, `/api/wire/archive` :199 | T-20 | **P**: parts via `analyst.actions`, `uct20.list` (A-iso); rundown text N |
| 122 | Earnings wire (detector table) | `api/services/wire/` | — | — | — | `/api/calendar/wire` `routers/wire.py:73` | — | N(none) |
| 123 | Brain Pack + semantic index (playbook, winrates, analogs) | R2 tarball → `/data/brain`, `brain_index.db` (`brain_kb_service.py:34,176`; `brain_service.py`) | setups, archive | — | nightly | `/api/setup-templates` `intelligence.py:66`, `/analogs` :240 | own + mixed | N(none) |
| 124 | Agent knowledge pack | `agent_knowledge_index.db` (`uct_agent/knowledge/index.py:41`), policy `docs/agent/knowledge/policy.json` | approved passages, 48 setup templates, setup records | — | — | gateway | own | N(off) `knowledge.search`, `setup.playbook`, `setup.record` (owner HOLD, `UCT_AGENT_KNOWLEDGE` off) |
| 125 | Wisdom (trader archive, team calls) | `/data/wisdom.db`, `wisdom_private.db` | records, calls, FTS | — | — | `/api/wisdom/archive/*` `wisdom_archive.py:75` | T-85 U | N(none) |
| 126 | Desk articles, sessions, education videos and transcripts | `desk.db`, `education.db` | articles, chapters, ticker mentions | — | — | `/api/desk/articles*`, `/api/education/*` `education.py:242-379` | own (X-14c) | N(none) |
| 127 | Web research (Perplexity) | `perplexity_search.py` (not stored) | answer, citations | — | live | used by AI Search, catalysts | T-89 U | N(off) `research.company` (paid; kept dark); turn-level `research__web` exists in the v1 / v2 planner (`turn_v2.py:776`) |

## 11. Screener, scans, saved screens

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Agent |
|---|---|---|---|---|---|---|---|
| 128 | Screener snapshot (`screener_rows`) | nightly build 03:00 ET (`main.py:3080,3166`) from bars, Massive, Finviz (02:45), FMP earnings dates, flow, insider, analyst → `/data/screener.db` (`snapshot_db.py:16,713`); intraday live overlay (`main.py:3787`) | about 306 catalog keys (`filters.py:206-1250`, `field_catalog` :1605): price, liquidity, chg_pct_1d…1y, MA distances, rsi14, adr, vol_ratio, sector, industry, market cap, RS family, earnings dates, flow, ratings | latest snapshot only | nightly + live overlay | `/api/screener/scan` `routers/screener.py:355`, `/count` :304, `/fields` :189; `query.run_scan` :2297 | **A-vis** `screen.run` / `screen.count` (`scan/kinds.py:16-20`): about 200 fields after hidden (`scan/hidden.py`) and `_agent_omit` (`screener.js:191-198`), ≤50 rows |
| 129 | Saved screens + starters | auth.db `screener_saved_screens` (`saved_screens.py:15-23`; starters in code :400-662) | id, user_id, name, spec_json (ScanSpec) | — | — | `/api/screener/saved-screens` `routers/screener.py:1175-1234` | **A-vis** `screen.saved` (own screens, read-only, runnable flag; `scan/screen.py:252-299`). Member data, not market data |
| 130 | Screen membership history ("new today") | `screen_membership` (`screener/membership.py:68`) | per-build membership | per build | nightly | `/api/screener/membership-diff` `screener_new_today.py:35` (dark) | N(none) |
| 131 | Indicator-formula scans, scan hits, sweeps | `scan_definition.py`, `scan_hits` / `scan_coverage` (`snapshot_db.py:504-534`), sweeps `main.py:3438,3538` | def_hash, hits | — | sweeps | `/api/scans/run` `scan_run.py:187`, `/api/scans/definition-results` `scan_results.py:107` | N(none): `scan` key refused (`scan/spec.py:28-33`) |
| 132 | Live scans (volume, gainers, IPO) + live volume scan | bars + Massive snapshot, about 60 s (`scan_volume.py`, `scan_gainers.py`, `scan_ipo.py`; `volume_live`) | — | session | live | `routers/scans.py:55-174`, `/api/volume-scan/live` `volume_scan.py:26` | N(none) (relative volume reachable via `screen.run`) |
| 133 | Period change (every US stock between two dates, PCHG) | Massive grouped daily (`scan_period.py:535,1020`), presets on disk | % change, sector, industry | any two dates | 300 s TTL + preset warm | `/api/scans/period-change` `scans.py:149` | N(off) `market.periodChange` (wave 14) |

## 12. RS, themes, sectors, industries, groups, lists

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Calculations | Access | Agent |
|---|---|---|---|---|---|---|---|---|
| 134 | Fast UCT RS ranking (hourly) | Massive 200 d bars → memory + `/data/rs_rankings_snapshot.json` (`rs_ranking.py:62,145-252`) | rs_rank 1-99, rs_return | current | hourly | 0.4×3m + 0.2×6m + 0.2×1m + 0.2×1w (`rs_weighted_return.py:47-52`) | `/api/rs-rankings` `routers/rs_ranking.py:179,206` | N(none): `rs_rank` / `rs_return` hidden (`hidden.py:37`) |
| 135 | Nightly IBD-style RS history | `rs_rating_history` in screener.db (`rs_history.py:322-337`) | ibd, m1..m12, score | about 252 sessions | 04:15 ET | 0.4·C/C63 + 0.2·C/C126 + 0.2·C/C189 + 0.2·C/C252 → percentile | screener fields `rs_rating_*` (`filters.py:745-800`) | **A-iso** `rs.leadership` (`kinds.py:241`); and `rs_rating_ibd` / `rs_rating_1m..12m` are **not hidden** in `screen.run` (see 2(c)) |
| 136 | RS Leaders / RS Emerging managed lists | `rs_lists.py:9-18`, 04:40 ET | members | current | daily | rules | prebuilt watchlists | N(none) |
| 137 | RS evidence (PIT forward-return measurement of RS signals) | `rs_evidence/` store + `rs/evidence.json` | — | nightly | nightly | forward returns | — | N(none) |
| 138 | Themes taxonomy + theme performance | `themes_taxonomy.json` → auth.db (`theme_db.py:198`); `/data/theme_performance.json` (`theme_performance.py:772`) | theme, members, equal-weight returns | periods | 15 min | equal-weight | `/api/theme-performance` `routers/theme_performance.py:188` | **A-vis** `themes` (`kinds.py:195`); screener `theme` field hidden |
| 139 | Theme rotation signals | `theme_performance.compute_rotation_signals` :865 | signals | — | 15 min | rotation | `/api/theme-rotation` :246 | **A-iso** `themes.rotation` (`kinds.py:331`) |
| 140 | Theme index candles | `theme_index.py:355` | synthetic OHLC | — | 15 min | equal-weight | `routers/theme_index.py:43-56` | N(none) |
| 141 | Theme engine AI memberships, member theme sets | auth.db `engine_membership_events`; `/data/theme_sets.db` (dark) | — | — | weekly | — | `routers/theme_engine.py`, `theme_sets.py:36-74` | N(none) |
| 142 | Industry map | Finviz Elite → SQLite (`industry_map.py:394-425`) | sector, industry | current | weekly | — | internal | **P** (read inside `rs.leadership`); screener `sector` / `industry` A-vis |
| 143 | Group stats, group rank, crowding, positioning | `group_stats.py`, `group_stats_calc.py`, `group_positioning.py` (evening, `main.py:11861`) | group fundamentals, breadth, short, insider, N-PORT | PIT | evening | aggregates | `/api/research/group-stats` `routers/group_stats.py:55` | **A-iso** `groups.rank`, `groups.crowding`, `group.drill` (`kinds.py:772,784,438`) |
| 144 | Sector strength (11 SPDRs) | Massive bars (`sector_strength.py:117`) | % change by period | periods | daily | rank | `routers/sector_strength.py:36` | N(off) `sectors.performance`: registered **without** isolation and EXCLUDED from prod for T-14 / N-16 (`agentProdKinds.test.js:35`; RESUME.md:17) |
| 145 | UCT 20 | wire push → `/data/uct20_compositions.json` (`uct20_nav.py:113`) | members, NAV | since start | daily | NAV | `/api/uct20/*` `engine_data.py:225-241` | **P** `uct20.list` A-iso (list only, no NAV) |
| 146 | Member watchlists | auth.db `watchlists`, `watchlist_items` (`auth_db.py:67,79`) | symbols, notes, flags | — | — | — | `routers/watchlists.py:101-654` | **P** via browser `watchlist.*` capabilities (`capabilities/watchlist.js`), not a data kind. Member data |
| 147 | Prebuilt watchlists | `api/data/prebuilt_lists.json` + `/data` overlay (monthly) | lists | — | monthly | — | watchlist routes | **P** (via `watchlist.open` / `show`) |
| 148 | Watchlist performance / intelligence / grades | Massive returns (`watchlist_performance.py:104`), `watchlist_intelligence.py`, `grade_watchlist.py` | returns | periods | on request | — | watchlist routes | N(none) |

## 13. Stock and market studies

| # | Dataset | Source → storage | Key fields | Depth | Freshness | Access | Agent |
|---|---|---|---|---|---|---|---|
| 149 | Pattern engine detections and outcomes; confirmed setups | `patterns.db` (`pattern_db.py`), jobs `main.py:10733-10794` | pattern, verdict, outcome | history | nightly | `routers/patterns.py:745-1410` | **A-iso** `stock.setups` (`kinds.py:553`) |
| 150 | Earnings setup grade | `setup_grade.py` (daily snapshot) | grade + weights | — | daily | `routers/expected_move.py:75` | N(none) (screener field hidden) |
| 151 | UCT Ratings (composite 0-99 + components) | `research/ratings.py:291`, `/data/research_ratings.db` 02:30 ET | composite, EPS, RS, SMR, AccDis… | current | nightly | `/api/research/ratings/{s}` `research.py:444` | **A-iso** `ratings` (`kinds.py:233`) |
| 152 | Setup history / study (SETH) | `setup_history.py:303,453`, `setup_history_calc.py:135-216` | 7 setups × phases, win rate, 5/20/60 d | multi-year | weekly | `/api/research/setup-history[/{t}]` `routers/setup_history.py:41,48` | **P** `stock.setupHistory` A-iso; `market.setupStudy` N(off) |
| 153 | Stock stats (ATR, HV, beta, drawdowns, returns) | `stock_stats_calc.py`, `realized_vol.py` | — | multi-year | held | `/api/research/stock-stats/{t}` `routers/stock_stats.py:36` | **A-iso** `stock.stats` (`kinds.py:695`) |
| 154 | Volume footprint | `volume_footprint_calc.py` | accum / dist, up / down vol | — | held | `routers/volume_footprint.py:38` | **A-iso** `stock.volumeFootprint` (`kinds.py:707`) |
| 155 | Factor exposure (6 ETF spreads) | `factor_exposure_calc.py` | betas | — | held | `routers/factor_exposure.py:40` | **A-iso** `stock.factorExposure` (`kinds.py:719`) |
| 156 | Seasonality (stock; board of 15 ETFs) | `seasonality.py:64`, `seasonality_board.py:337` | by month / weekday stats | stock history | held | `/api/research/seasonality/{s}` `routers/seasonality.py:125`, `/seasonality-board` :155 | **A-iso** `seasonality.stock`, `seasonality.board` (`kinds.py:483,494`) |
| 157 | Market history (SPX / NDX corrections and bears) | `market_history_calc.py:43-52`, `market_history.py:478,487` | depth, duration, recovery, rally, leaders | index store | evening build | `/api/research/market-history` `routers/market_history.py:37` | N(off) `market.history`. Same discrepancy as row 71: repo docs list it as armed |
| 158 | Long-run leaders (LEAD) | `scan_period` based (`leaders_long_run.py`) | leaders | — | — | — | N(off) `leaders.longRun` (excluded: a vendor request on the Agent path, RESUME.md:22) |
| 159 | Events timeline per stock | UCT event stores (`events_timeline.py`) | earnings, splits, filings | — | held | — | **A-iso** `stock.eventsTimeline` (`kinds.py:564`) |
| 160 | Event study engine outputs (EVST) | `market_intel/event_study.py:362,584` over series adapters | per event dates, forward returns, baseline | 2000 on (calendar) | held per evening (member route) | `/api/research/event-study` `routers/event_study.py:52` | **P** `history.eventStudy` (A-vis kind, local-only capability): technical-only, events dropped (see 2(a)) |
| 161 | Since-mention ticker returns (Desk) | `ticker_returns.py` | returns | — | — | `routers/education.py:293` | N(none) |
| 162 | Backtest result sets (screener / strategy / Pine / pattern) | `screener/backtest.py:885`, `backtest_engine.py`, `pattern_backtest.py` (jobs) | signals, fwd returns | bars history | job | `/api/screener/backtest` `screener_backtest.py:1166`, `/api/backtest` `backtest.py:52` | N(none) |

---

## 14. The integrator's data-wave program: state and coordination

**Who and what.** Owner tag `terminal-data`, the "integrator", working under the owner's delegations of 2026-11-19 and 11-24.

**The data waves.** Waves 1-14 added **72 thin, held-only, model-isolated kinds**, each "the Agent half" of a Terminal panel.
- Registry history: `api/services/uct_agent/marketdata/kinds.py:1-90`.
- Contract: MD-1 v1.20 (`docs/agent/program/contracts/MD-1-market-data.md` §4.10-4.23).
- Ledger rows: `docs/terminal-research/00-program-control/LEDGER.md:5359` (wave 14).
- Each kind has a capability in `app/src/agent/capabilities/terminalDataWave{2..14}.js` and is added to `turn.LOCAL_ONLY_ACTIONS`.
- Wave 14 (2026-11-28, commits `2f0f44c61e` + `9d40f4b17f`) came from a "2026-11-27 gap audit (A1-A3)". That audit document is **not on master**; only its IDs are cited (D5-D10, N-C*, R4/R6, P3).

**Totals registered on master.**
- 85 market kinds + 3 scan + 3 knowledge = **91** registered.
- PL brief: 77 are listed in production. That is 13 model-visible + 52 isolated served + 12 off by owner.
- The 14 never listed: `earnings.callSearch`, `earnings.callThemes`, `fed.watch`, `catalysts.board`, `sectors.performance`, `index.quote`, `commodity.quote`, `crypto.quote`, `research.company`, `knowledge.search`, `setup.playbook`, `setup.record`, `leaders.longRun`, `congress.trades`. Reasons are in RESUME.md:12-22 and `agentProdKinds.test.js:35`.

**Open-to-members package.**
- Decided by the integrator on 2026-11-24 (RESUME.md:3-30): `UCT_AGENT_MEMBERS_ENABLED=1`, `DAILY_CAP=50`, `BUDGET_USD=15`.
- It also arms 58 isolated kinds, generated from kinds.py (feature_flags.json `knobs.UCT_AGENT_ISOLATED_KINDS`).
- The ledger shows these as **pending** (owner-run commands). The 13 + 52 figure comes from the PL.

**Discrepancy to reconcile.**
- `app/src/agent/agentProdKinds.test.js:21-32` (PROD_KINDS) and RESUME.md:24-25 still list `insider.market`, `market.history`, `econ.latest`, `market.liquidity`, `market.oil` and `market.analogs` as served.
- The PL brief says the owner turned them off.
- Wave 14's seven were never added to PROD_KINDS.
- The MD-1 §8.1 notices for v1.9-v1.20 are still owed by a person (MD-1 header; RESUME.md:30).

**The same day's licensing note.**
- Commit `bfc7448e0a` (PR #3103, branch `plan/uct-data-language`) records the owner's "everything cleared" answer for member display.
- AI rows T-14 / N-16 / T-44 are explicitly **not** moved (register :125-128). So the waves stay model-isolated by design.
- The branch name suggests a "UCT data language" plan, but no such plan document is on master. Ask the integrator.

**Coordination points.**
1. **The waves add breadth of reach, not reasoning.** Every one is a held-only, member-display read with a fixed card. None gives the model a value, a join, a condition search or a computation. A catalog / query / compute layer does not duplicate them: it would sit beside or under them.
   - The held-only readers (`*_held.py`, `held_reads.KeyedHeld`) are reusable as the "no work on the Agent path" data sources a query layer would call.
2. **Terminal gap audit IDs.** The integrator is still closing gaps on Terminal panels (PEER nightly D7, new panels D6/D8-D10, speed pass R4/R6). Their next waves would naturally hit rows that are N(none) above: options vol / chain, the flow tape, market indicators, sentiment, Trade Exchange News and tweets.
   - **Agree ownership of the "Agent half" of rows 75, 76, 69, 79, 95 and 115 before either side starts.**
3. **Arming.** 12 wave 13/14 kinds are off by owner decision. Any new layer that reads the same stores (econ, analogs, period change) inherits that decision.
4. **Shared files.** `kinds.py` and `turn.LOCAL_ONLY_ACTIONS` are edited every wave (wave 14's flow-worker classification note: `turn.py` is "stranded, not exercised"). A new registrar module (gateway `REGISTRARS`, `gateway.py:70`) avoids merge contention.

---

## 15. Deliverable 2: research and scanning capabilities

### (a) Existing deterministic analysis tools

| Tool | What it computes | Inputs | Agent can call? |
|---|---|---|---|
| **Event study** `market_intel/event_study.py` (`validate` :126, `_study` :362, `run` :584) | For every session a condition holds or crosses: the forward price return of an outcome symbol (exit / entry close − 1), hit rate, mean / median / best / worst, all-session baseline, per-event list (≤60) | Condition series from `series_adapters.py:436` (breadth, technical: rsi, pct_from_sma, bb_pct_b, macd_hist, gap_pct, pct_from_high, **day_pct** :136, cot, econ, …). Ops below / above / cross_* / on_release; transform level / change; compound `{all:[2-3]}`; horizons sessions ≤504 or months ≤24 (≤6); entry event_close / next_close; episodes first / all; `last` ≤60; non_overlapping; start / end | **Partly.** `history.eventStudy` (`history_event_study.py`, `kinds.py:161`): technical only (`history_note.py:11`); condition symbol = outcome symbol (`history_note.py:19`); session horizons ≤4; no episodes / compound / months; envelope **drops `events`** (aggregates only); capability `history.afterEvent` is LOCAL_ONLY, so the model sees nothing. The member route `/api/research/event-study` (`event_study_member.py:254,498`) allows breadth / technical / COT with a separate condition symbol and lists per-event dates, but has no `last` / `since` |
| **Breadth event search** `market_intel/breadth_events.py` (:60,119,186) | Dates / episodes / counts where one breadth series meets a threshold or crossing | universe, metric (26), op, level, find last / first / count / episodes / longest, start / end | A-iso (`breadth.history`); no forward returns; no price conditions |
| **Breadth reads** `market_intel/breadth_reads.py` (:88,252,377) + `uct_agent/breadth_select.py` | value / compare (date vs date, change) / series summary / last-N rows (≤250) | universe us / nyse / nasdaq, ≤4 metrics, dates | A-iso (`breadth.show`, `/api/agent/breadth`); model gets dates only (`/api/agent/breadth/dates` `uct_agent.py:1065`) |
| **Breadth reading** `breadth_reading.py:407` | percentile of a reading, streak, **SPY +5/+20/+60 after similar readings** vs baseline | universe, metric, date | N |
| **Breadth analogues** `breadth_analogues.py:113,135,162` | nearest past sessions by 16 weighted z-scored breadth features; S&P fwd 5/10/20/60 | top_n | N(off) `market.analogs` (held only) |
| **Setup study / history** `setup_history.py`, `setup_history_calc.py` | 7 AST setups × market phase: signals, win rate, avg / median at 5/20/60 d vs baseline | phase / ticker | `stock.setupHistory` A-iso; `market.setupStudy` N(off) |
| **Period change** `scan_period.py:535` | every US stock's % change between two dates, ranked | start, end, side | N(off) `market.periodChange` |
| **Seasonality** `seasonality.py:64`, `seasonality_board.py` | by-month / weekday n, avg, median, % up | symbol | A-iso |
| **Market history** `market_history_calc.py` | SPX / NDX 10% / 20% declines, recovery, rally +1/3/6/12 mo, leaders | index | N(off) |
| **Stock stats / VFP / factor** `stock_stats_calc.py`, `volume_footprint_calc.py`, `factor_exposure_calc.py` | ATR, HV, beta, drawdowns; accumulation; factor betas | symbol | A-iso |
| **Screener engine** `screener/query.py` (`build_scan_sql` :1619, `run_scan` :2297, `coverage_for` :1986) | filter / sort / weighted rank over the nightly snapshot, coverage receipt | ScanSpec `{filters, sort, view, columns, rank{criteria≤8}, logic}` (`scan/spec.py:35`) | **A-vis** `screen.run` / `count` (≤50 rows, 1 scan per turn) |
| **Criteria language** `screener/grammar.py` (`compile_text`, `explain` :579) | deterministic text → spec + explanation | ≤600 chars, `SCREENER_LOGIC_ENABLED` | server supports `text` in `screen.run` (`scan/sources.py:100-124`), but the browser never sends it (`screener.js:807-809`) |
| **Screener backtest** `screener/backtest.py:885` | next-open forward returns of a screen's signals at 5/10/20, baseline, ≥30 signals | spec / saved screen | N |
| **RS ratings** `rs_weighted_return.py:47-70`, `rs_ranking.py:239`, `rs_history.py:8-60` | fast hourly rank and nightly IBD-style rank (formulas in rows 134-135); RS line / Mansfield `relative_strength.py` | bars | `rs.leadership` A-iso; `rs_rating_*` screener fields A-vis (unruled, see (c)) |
| **Other** | strategy / Pine / options / pattern backtests (`backtest_engine.py`, `pine_strategy_backtest.py:240`, `options_backtest.py`, `pattern_backtest.py`); `ep_base_rate.py`; `knowledge/stats.py` (Wilson interval); voice tools `get_breadth_history`, `find_historical_analogs`, `backtest_pattern` (`voice_deep_data_tools.py:414`, `brain_service.py:227`) | — | N (voice / Compass tools are outside the UCT Agent) |
| **Catalogs that exist** | `gateway.describe()` (`gateway.py:276`, value-free kind list, **no caller**); `series_adapters.research_catalog()` (:472); `pineDataCatalog.json` + `pine_data_catalog.py` (11 Pine data families with licence blocks); screener `field_catalog()` (`filters.py:1605`); `market_indicators/registry.py`; econ `registry/series.json` (237) | — | no general dataset catalog or query layer exists |

### (b) What the two example questions need, step by step

**Example 1:** "How does today's breadth compare to a month ago, when SPY was down 5% in a day? When were the last five times that happened, and what happened over the following 30 days?"

| Step | Need | Exists today | Gap |
|---|---|---|---|
| 1. Resolve "a month ago, when SPY was down 5%" to a date, and check the premise | A deterministic date search: SPY day_pct ≤ −5 in a window | `day_pct` adapter (`series_adapters.py:136`) and `event_study` can find it. `bars.daily` (A-vis) returns raw OHLC with no daily change, so the model would do arithmetic | **MISSING:** a model-visible `events.find(series=SPY day_pct, op, threshold, window)` that returns dates. The Agent event-study envelope drops `events`, and the model sees nothing anyway |
| 2. Breadth on that date vs today, same measures | Compare two dates | `breadth.show` compare mode (`breadth_reads.py:128-134, 350-355`) | Works for the member (A-iso). "Today" = latest **finalized** session (D-1 / D-2); a live overlay applies only to `value` mode (`breadth_now.wants_current` :57). UCT universe refused. Model gets no values |
| 3. Last five SPY −5% days in history | Ordered event list | `event_study` `last=5` (:447); member EVST lists per-event dates | **MISSING** in the Agent envelope: dates are dropped. `episodes` is not exposed (consecutive −5% days merge, `NOTE_FIRST_OF_RUN`). Calendar from 2000 only |
| 4. Following 30 days, for SPY | Forward return 21 sessions or 1 calendar month | Agent `horizons=[21]`; months only on the member route (`event_study.py:295`) | Per-event returns are dropped from the Agent envelope |
| 4b. Following 30 days, for breadth | Breadth outcome after each event | none: the event study outcome is price only (`event_study.py:370`) | **MISSING:** `stats.forwardChange(series, dates, horizon)` over any series (breadth / indicator); or N `breadth.show` compares (fits the 8-read budget only barely). Breadth history starts 2008 / 2009 |
| 5. One table: date, SPY move, SPY +21, breadth then / +30, today vs then | A join of event dates × price × breadth | only per-horizon aggregate tables (`event_study_answer.py:68`) | **MISSING:** a composed per-event result (a join on date) |
| 6. Model explains the comparison | Model reasoning over results | ADR-005: breadth and event-study figures never reach the model; v2 returns `ISOLATED_NOTE` (`turn_v2.py:120,349-360`) | **BLOCKER (policy):** needs either an owner-approved value-free summary (ranks, directions, counts, dates; ADR-005 "separately reviewed interface") or a deterministic narrative generator |

**Example 2:** "Run my momentum scan, rank the results by relative strength, exclude stocks with earnings this week, and open charts for the top four."

| Step | Need | Exists today | Gap |
|---|---|---|---|
| 1. Resolve "my momentum scan" | Name → saved screen | browser `screener.runSaved` name match: exact, then fuzzy, mine + starters (`screener.js:1313-1328`); clarify listing real names on a miss | Server has no name lookup (`saved_id` only, `scan/sources.py:90-98`). `screen.saved` costs the turn's **one scan** (`gateway.py:64`), so list + run in the same turn is refused. Screens using hidden / `scan` keys are not runnable |
| 2. Run it | `screen.run {saved_id}` | yes (A-vis) | ≤50 rows to the model; v2 result text truncated at 2,000 chars (`turn_v2.py:40,341`) |
| 3. Rank by relative strength | Sort by an RS field | `rs_rank` is hidden and the phrases "rank by RS / rs rating" are refused (F-16, `hidden.py:74-78`; fast path `screener.js:1225-1238`). `rs_rating_ibd`, `rs_rating_3m` and others are **not hidden** and are sortable (`filters.py:767-797`) | **Unruled:** under `RS_RANK_IBD_ENABLED`, `rs_rating_ibd` equals `rs_rank` (`filters.py:2206`). Either the F-16 hole is closed or the owner allows RS for the model. RS fields may be NULL while RS_V2 / RS_HISTORY are dark (the browser then refuses to call the order a ranking, `screener.js:715-727`) |
| 4. Exclude earnings this week | Filter `days_to_earnings` | `days_to_earnings gt N` (`filters.py:996-1002`) | Drops unknown-date names too (no null op, `filters.py:1251-1255`; `logic` "none" needs `SCREENER_LOGIC_ENABLED`). "This week" means calendar week end, but the field counts days from the snapshot (can be a day off). Modifying a saved screen's run in place = refine (`refine.py:167-220`); a refinement re-run costs another scan in the same turn |
| 5. Combine run + rank + exclude in ONE scan | Saved spec ⊕ delta | `refine.compose` (server) / `scanRefine.js` (browser) compose onto `lastScreen` | Today this is two scan reads (run the saved screen, then refine) unless the planner composes the saved spec itself; `screen.saved` returns the spec, but that read is itself the one scan |
| 6. Open charts for the top four | Chart producer from results | `widget.addCharts {from: lastScreen / alias, top: 4}` (`workspace.js:303-328`, ≤12); v2 `as` binding (`steps.js:82-115`); re-runs the screen at apply (`compose.js:1-20`) | Works by reference. `chartGrid.set` / `multiChart.*` take literal tickers only. First-N of an unrankable order is refused (`compose.js:232-234`) |

### (c) The scanning family end to end

| Capability | Exists | Missing |
|---|---|---|
| **Access saved scans** | `screen.saved` (own screens, newest 100, runnable + reason; `scan/screen.py:252-299`); `screener.listSaved` (`screener.js:1358`); model context carries saved id / name (≤40, `screener.js:1130`) | Server-side name lookup; starters / public screens absent from `screen.saved`; reading consumes the one scan |
| **Explain criteria** | `grammar.explain` (`grammar.py:579`) for `text` only; browser `describeFilter` / `specParts` words in the run card (`screener.js:276-315`) | No "explain saved screen X" without running it; no server explanation of a saved spec |
| **Run** | `screen.run` / `count` with `spec`, `saved_id` or `text` (`scan/kinds.py`); coverage receipt and `as_of` (`screen.py:89-167`); about 200 Agent fields | `text` never sent by the browser; 1 scan per turn; ≤50 rows; snapshot only (no historical screen "as of date X"); 72 `_agent_omit` keys |
| **Create / modify via NL** | Planner writes ScanSpec; `refine.compose` + `validate_last_screen` (`refine.py:118-220`); `screener.saveAs` (new screen, confirm), `duplicateSaved`, `renameSaved`, `deleteSaved` (`savedScreens.js:155-239`) | **Edit a saved screen's criteria: not offered** (`savedScreens.js:16-17`; PUT sends name only, :94, though the server PUT accepts `spec`, `routers/screener.py:1213`). `/api/screener/compile` NL compiler unused (`sources.py:11-13`) |
| **Rank and filter** | sort by any visible scalar field; weighted rank ≤8 criteria (`screener.js:89,1043`); browser post-filter screen measures ($vol, vol, close, `sessionMeasures.js:17-19`) | RS ranking unruled (hidden vs visible RS fields); null-aware filters; post-filter by data outside the snapshot (e.g. live quote, flow, breadth) |
| **Open charts / populate watchlists** | `widget.addCharts {from, top≤12}`; `watchlist.add {from, top≤1000}` + `watchlist.create as` (`watchlist.js:534,720-748`); session memory of shown tickers ("open the third one", `useAgent.js:1382-1386`, `memory.js:70`) | `chartGrid.set` / `multiChart` by reference; `screen_promote` route (dark) unused |
| **Backtest / history of a scan** | `screener/backtest.py` (member route) | N for the Agent; no "how did this scan do" |

---

## 16. Genuine blockers

1. **ADR-005 plus the AI licensing rows.** Model isolation (`ADR-005-model-isolation.md:3`: "no relaxation until a separately reviewed interface is approved") and T-14 / N-16 (R) and T-44 (U) mean the model cannot reason over breadth, event-study, RS, options or FMP-derived values. This is an owner decision, not engineering. Both examples hit it.
2. **Two owner rulings pending.**
   - RS ranking for the model: `rs_rank` is hidden, but `rs_rating_ibd` and the other `rs_rating_*` fields are not.
   - Whether wave 13/14 kinds stay off, since a query layer over analogs / period change / econ inherits that.
3. **Repo vs production records disagree.** PROD_KINDS / RESUME list six kinds as armed that the PL says are off. Without production reads, this analysis cannot settle it.
4. **The gap-audit document behind wave 14** (A1-A3, D5-D10, R4 / R6, N-C*) is not on master. It is needed to avoid duplicating the integrator's next waves.
