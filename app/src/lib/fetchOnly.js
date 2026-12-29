// app/src/lib/fetchOnly.js
//
// A PART OF THE APP FETCHED, AND NOTHING OF IT RUN (2026-12-28, review of #6682, finding A4). An `import()` runs what it fetches in the task the last
// file arrives in, wherever the member is by then: for the chart that is one task of 40 to 60 ms (127 to 259 on a slow PC). Fetched first, the
// code can be run when nothing is going on (chart/pane/ReadyChartPane.jsx prepareChartPane).
//
// `importStand`: an `import()` of an EMPTY module that stands for the part. The build gives that import the part's own list of files
// (scripts/leanPreload.mjs FILES_ONLY), Vite puts a <link rel="modulepreload"> in the page for each before it imports the empty module, and
// a browser fetches and compiles what such a link names but never runs it.

const LINKS = 'link[rel="modulepreload"]'
/** Files that have not all landed by now are left to the `import()` that runs them. */
export const FETCH_ONLY_MAX_MS = 20_000
const supported = () => { try { return document.createElement('link').relList.supports('modulepreload') } catch { return false } }

/** Resolves once the part's files are here; at once in a browser without such links (Safari before 17). Rejects when the stand cannot be fetched. */
export async function fetchOnly(importStand) {
  if (!supported()) return
  const had = new Set(document.querySelectorAll(LINKS))
  const stand = importStand()   // (its links are in the page when this returns)
  const landed = [...document.querySelectorAll(LINKS)].filter((l) => !had.has(l))
    .map((l) => new Promise((done) => { l.addEventListener('load', done, { once: true }); l.addEventListener('error', done, { once: true }) }))
  let late
  await Promise.race([Promise.all([stand, ...landed]), new Promise((done) => { late = setTimeout(done, FETCH_ONLY_MAX_MS) })]).finally(() => clearTimeout(late))
}
