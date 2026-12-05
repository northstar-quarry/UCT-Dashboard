#!/usr/bin/env node
// ── UCT Agent answer tables: REAL-LAYOUT measurement (owner live findings 2026-12-05) ──────────────────────────────
//
// jsdom lays nothing out, so the narrow-panel rules (AgentResult.module.css) are measured here in a real browser:
// the REAL AgentResult component and the REAL panel stylesheet (AgentPanel.module.css) are bundled with esbuild,
// mounted at fixed Agent panel widths, and measured by headless Chrome. Nothing talks to a server.
//
//   ⛔ EVERY TICKER AND VALUE BELOW IS INVENTED. Never put a real market value in this file.
//
// Run (from app/):
//   node scripts/measure-agent-tables.mjs                       # assert: exits 1 on any failure
//   node scripts/measure-agent-tables.mjs --src <dir>           # measure another checkout's src/ (e.g. a baseline)
//   node scripts/measure-agent-tables.mjs --legacy-values       # the scan figures as the pre-2026-12-05 formatter wrote them
//   node scripts/measure-agent-tables.mjs --report              # print, never fail (for a before/after comparison)
// Chrome: $CHROME, else the usual install paths.
//
// Asserted at panel widths 320 (min), 392 (default), 560, 640, 760 (max):
//   · every heading and every figure / ticker cell renders on ONE line (a free-text column may wrap);
//   · the panel and the transcript never scroll sideways; a table wider than its card scrolls in its own box, which is
//     then a named region and keeps its first column pinned (scrolled to the far end, the first cell has not moved);
//   · no panel width a member can drag to stacks a table.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const app = resolve(here, '..')
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null }
const flag = (name) => process.argv.includes(name)
const src = resolve(arg('--src') || join(app, 'src'))
const report = flag('--report')
const legacy = flag('--legacy-values')
const WIDTHS = [320, 392, 560, 640, 760]

const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => p && existsSync(p))
if (!chrome) { console.error('No Chrome / Chromium found: set CHROME'); process.exit(2) }

// ── fixtures: the shapes the capabilities send (screener runSpec, a study summary, fundamentals history, compare) ──
const scanRow = (t) => (legacy
  ? { ticker: t, price: '$1,234.56', market_cap: '$1,234,567,890,123', avg_volume_30d: '12,345,678', eps_next_5y_growth: '23.45%', chg_pct_1d: '-12.34%' }
  : { ticker: t, price: '$1,234.56', market_cap: '$1.23T', avg_volume_30d: '12.3M', eps_next_5y_growth: '23.45%', chg_pct_1d: '-12.34%' })
const FIXTURES = {
  scan: { kind: 'table', text: 'Screen: 1,234 stocks match (Criterion one · Criterion two · Criterion three). Showing the first 8 by a ranked measure (highest first).',
    table: { columns: [{ key: 'ticker', label: 'Symbol' }, { key: 'price', label: 'Price' }, { key: 'market_cap', label: 'Market Cap' }, { key: 'avg_volume_30d', label: 'Avg Volume (30d)' }, { key: 'eps_next_5y_growth', label: 'EPS Growth Next 5Y (est)' }, { key: 'chg_pct_1d', label: 'Chg 1D' }],
      rows: ['ABCD', 'WXYZ', 'QRST', 'LMNOP', 'EFG', 'HIJK', 'UVW', 'MNOQ'].map(scanRow) } },
  study: { kind: 'study', title: 'An invented study', interpretation: ['An invented interpretation line.'],
    // (legacy: the pre-2026-12-05 cells, n and dates packed into value cells; now: study/display.py one figure per cell)
    summary: legacy
      ? { columns: [['measure', 'Measure'], ['n', 'N'], ['positive', '% positive'], ['median', 'Median'], ['mean', 'Mean'], ['middle', 'Middle half'], ['low', 'Lowest'], ['high', 'Highest']].map(([key, label]) => ({ key, label })),
        rows: Array.from({ length: 6 }, (_, i) => ({ measure: i % 2 ? 'All sessions, Jan 2, 2004 to Jan 2, 2026' : '20-session forward return', n: '1,234', positive: '62% (765 of 1,234)', median: '+1.23%', mean: '+1.45%', middle: '-2.34% to +4.56%', low: '-23.45% (Mar 9, 2009)', high: '+34.56% (Apr 6, 2020)' })) }
      : { columns: [['measure', 'Measure'], ['n', 'N'], ['up', 'N up'], ['positive', '% positive'], ['median', 'Median'], ['mean', 'Mean'], ['middle', 'Middle half'], ['low', 'Lowest'], ['high', 'Highest'], ['low_on', 'Lowest on'], ['high_on', 'Highest on']].map(([key, label]) => ({ key, label })),
        rows: Array.from({ length: 6 }, (_, i) => ({ measure: i % 2 ? 'All sessions, Jan 2, 2004 to Jan 2, 2026' : '20-session forward return', n: '1,234', up: '765', positive: '62%', median: '+1.23%', mean: '+1.45%', middle: '-2.34% to +4.56%', low: '-23.45%', high: '+34.56%', low_on: 'Mar 9, 2009', high_on: 'Apr 6, 2020' })) } },
  fundHistory: { kind: 'table', text: 'ABCD over time, each value as known when its filing became public:',
    table: { columns: [{ key: 'metric', label: 'Metric' }, { key: 'period', label: 'Period end' }, { key: 'value', label: 'Value' }, { key: 'public', label: 'Public' }],
      rows: Array.from({ length: 6 }, () => ({ metric: 'Free cash flow per share', period: 'Mar 31, 2025', value: '$12.34B', public: 'Apr 30, 2025' })) } },
  compare: { kind: 'table', text: 'ABCD vs WXYZ — invented fundamentals.',
    table: { columns: [{ key: 'metric', label: '' }, { key: 'a', label: 'ABCD' }, { key: 'b', label: 'WXYZ' }],
      rows: ['Market cap', 'P/E (trailing)', 'Revenue growth', 'Operating margin', 'Next earnings'].map(metric => ({ metric, a: '$1.23T', b: '12.34%' })) } },
}

const dir = mkdtempSync(join(tmpdir(), 'agent-tables-'))
try {
  const entry = join(dir, 'entry.jsx')
  writeFileSync(entry, `
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import AgentResult from ${JSON.stringify(pathToFileURL(join(src, 'agent/AgentResult.jsx')).pathname.replace(/^\/([A-Za-z]:)/, '$1'))}
import panel from ${JSON.stringify(pathToFileURL(join(src, 'agent/AgentPanel.module.css')).pathname.replace(/^\/([A-Za-z]:)/, '$1'))}
const FIX = ${JSON.stringify(FIXTURES)}
const WIDTHS = ${JSON.stringify(WIDTHS)}
const root = document.getElementById('root')
flushSync(() => createRoot(root).render(WIDTHS.map(w => (
  <div key={w} className={panel.panel} style={{ '--agent-w': w + 'px', height: 1800 }} data-w={w}>
    <div className={panel.list}>
      {Object.entries(FIX).map(([name, view]) => (
        <div key={name} className={panel.agentRow} data-fixture={name}>
          <span className={panel.avatar} />
          <div className={panel.agentCol + ' ' + panel.wideCol}><AgentResult view={view} /></div>
        </div>
      ))}
      <div style={{ height: 4000, flex: 'none' }} />
    </div>
  </div>
))))
const lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top))).size }
setTimeout(() => {
  const out = []
  for (const p of document.querySelectorAll('[data-w]')) {
    const list = p.firstElementChild
    for (const row of list.querySelectorAll('[data-fixture]')) {
      const card = row.querySelector('[data-testid="agent-result"]')
      const table = card.querySelector('table')
      const box = table.parentElement
      const stacked = getComputedStyle(table.querySelector('thead')).position === 'absolute'
      const bad = []
      if (!stacked) for (const c of table.querySelectorAll('th, td')) {
        if (c.tagName === 'TD' && /(^|_)text(_|$)/.test(c.className)) continue
        const n = lines(c); if (n > 1) bad.push((c.textContent || '(blank)') + ' x' + n)
      }
      const wide = box.scrollWidth > box.clientWidth + 1
      let pinned = null
      if (wide) {
        const first = table.querySelector('tbody td'); const x0 = first.getBoundingClientRect().left
        box.scrollLeft = box.scrollWidth; pinned = Math.abs(first.getBoundingClientRect().left - x0) <= 1; box.scrollLeft = 0
      }
      out.push({ w: +p.dataset.w, fixture: row.dataset.fixture, stacked, height: Math.round(card.getBoundingClientRect().height),
        tableW: Math.round(table.scrollWidth), room: box.clientWidth, wide, region: box.getAttribute('role') === 'region', pinned,
        listSideways: list.scrollWidth > list.clientWidth + 1, panelSideways: p.scrollWidth > p.clientWidth + 1, wrapped: bad })
    }
  }
  document.getElementById('out').textContent = JSON.stringify(out)
}, 400)
`)
  await build({ entryPoints: [entry], bundle: true, outdir: dir, format: 'iife', jsx: 'automatic', loader: { '.js': 'jsx' },
    nodePaths: [join(app, 'node_modules')], define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.MODE': '"production"' },
    logLevel: 'error' })
  // esbuild's CSS modules scope CONTAINER names per file ("AgentPanel_agentlist"); Vite's (postcss-modules) keep them
  // global, which is what the app relies on (the panel names the container, the answer card queries it): match Vite
  const css = join(dir, 'entry.css')
  writeFileSync(css, readFileSync(css, 'utf8').replace(/[A-Za-z0-9]+_agentlist/g, 'agentlist'))
  writeFileSync(join(dir, 'page.html'), `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="entry.css">
<style>:root{--bg-elevated:#1a1a1d;--bg-surface:#111;--border:#333;--border-accent:#555;--text:#ddd;--text-bright:#fff;--text-muted:#999;--ut-gold:#c9a227;--ut-gold-glow:#5a4a10}
body{margin:0;display:flex;gap:16px;align-items:flex-start;background:#000;font-family:'Instrument Sans',system-ui,-apple-system,'Segoe UI',sans-serif}#out{display:none}</style></head>
<body><div id="root" style="display:flex;gap:16px;align-items:flex-start"></div><pre id="out"></pre><script src="entry.js"></script></body></html>`)
  const dom = execFileSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'profile')}`,
    '--allow-file-access-from-files', '--window-size=4200,1900', '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(join(dir, 'page.html')).href],
  { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })
  const m = dom.match(/<pre id="out">([^<]*)<\/pre>/)
  if (!m || !m[1]) { console.error('The page wrote no measurement (a bundle error?)'); process.exit(2) }
  const rows = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
  const fails = []
  console.log('panel  fixture      layout   card-h  table/room   sideways-box  pinned  wrapped cells')
  for (const r of rows) {
    console.log(`${String(r.w).padEnd(6)} ${r.fixture.padEnd(12)} ${(r.stacked ? 'stacked' : 'table').padEnd(8)} ${String(r.height).padStart(6)}  ${`${r.tableW}/${r.room}`.padEnd(11)}  ${(r.wide ? (r.region ? 'yes (region)' : 'yes (NO REGION)') : 'no').padEnd(12)}  ${r.pinned == null ? '-' : r.pinned ? 'yes' : 'NO'}     ${r.wrapped.length ? r.wrapped.slice(0, 4).join(' | ') : '-'}`)
    const at = `${r.w}px ${r.fixture}`
    if (r.stacked) fails.push(`${at}: stacked at a panel width a member can drag to`)
    if (r.wrapped.length) fails.push(`${at}: ${r.wrapped.length} heading / figure cell(s) on more than one line (${r.wrapped.slice(0, 3).join(' | ')})`)
    if (r.listSideways || r.panelSideways) fails.push(`${at}: the ${r.panelSideways ? 'panel' : 'transcript'} scrolls sideways`)
    if (r.wide && !r.region) fails.push(`${at}: a table wider than its card is not a named scroll region`)
    if (r.wide && !r.pinned) fails.push(`${at}: the first column is not pinned while the table scrolls`)
  }
  if (fails.length && !report) { console.error(`\n${fails.length} failure(s):\n  ${fails.join('\n  ')}`); process.exit(1) }
  console.log(fails.length ? `\n(${fails.length} failure(s), --report: not failing)` : '\nall assertions hold')
} finally {
  if (process.env.KEEP_DIR) console.log(`kept: ${dir}`)
  else rmSync(dir, { recursive: true, force: true })
}
