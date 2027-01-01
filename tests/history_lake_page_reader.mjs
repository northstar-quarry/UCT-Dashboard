/**
 * TESTS ONLY (tests/test_history_lake_year_roll.py): read a lake tree the way a member's page does. The page's own modules
 * (barStore/historyFeed.js over historyLake/source.js) ask the edge's own handler (edge/bars-edge-router/history.js), whose
 * bucket is a folder laid out like R2. Nothing here goes to a network.
 *
 *   node history_lake_page_reader.mjs <job.json> <answers.json>
 *
 * job: { phases: [{ name, dir, now, asks: [{ id, op, key, before, bars }] }], open: [{ id, key, before, bars }] }
 *   Each phase is a page opened then (`now`: its clock, ms), over the tree `dir`. `open` is asked in every phase by ONE
 *   page that was opened in the first one and never reloaded.
 * answers: { <phase>: { got: { id: answer }, asked: [[method, url, status]], open: { got, asked } } }
 */
import { register } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

// Vite's extensionless relative imports and its JSON modules, for plain Node (as edge/.../test-support/extensionless.mjs)
register('data:text/javascript,' + encodeURIComponent(`
  import { readFile } from 'node:fs/promises'
  export async function resolve(s, c, next) {
    try { return await next(s, c) } catch (e) {
      if (e?.code === 'ERR_MODULE_NOT_FOUND' && /^\\.\\.?\\//.test(s) && !/\\.[a-z]+$/i.test(s)) return next(s + '.js', c)
      throw e
    }
  }
  export async function load(url, c, next) {
    if (!url.endsWith('.json')) return next(url, c)
    return { format: 'module', source: 'export default ' + await readFile(new URL(url), 'utf8'), shortCircuit: true }
  }`))
const { handleHistory } = await import('../edge/bars-edge-router/history.js')
const { createHistorySource } = await import('../app/src/data/historyLake/source.js')
const { createHistoryFeed } = await import('../app/src/data/barStore/historyFeed.js')

/** One page: its feed, and what it asked. `at`: { dir, now }, changed under it when the lake is published again. */
function openPage(at) {
  const asked = []
  const bucket = {
    async get(key, o) {
      const path = join(at.dir, ...key.split('/'))
      if (!existsSync(path)) return null
      let b = readFileSync(path)
      if (o?.range) b = b.subarray(o.range.offset, o.range.offset + o.range.length)
      return { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }
    },
  }
  const fetch = async (url, { method = 'GET' } = {}) => {
    const res = await handleHistory(new Request('https://edge.test' + url, { method, headers: { 'accept-encoding': 'br' } }),
      { HISTORY: bucket, HISTORY_PREFIX: 'hist/' }, async () => true, null)
    asked.push([method, url, res.status])
    let body = Buffer.from(await res.arrayBuffer())
    const headers = new Headers(res.headers)
    if (headers.get('content-encoding') === 'br') {           // what a browser does before the page sees the body
      headers.delete('content-encoding')
      if (body.length) body = brotliDecompressSync(body)
    }
    return new Response(method === 'HEAD' ? null : body, { status: res.status, headers })
  }
  return { asked, feed: createHistoryFeed({ source: createHistorySource({ fetch }), now: () => at.now }) }
}

const rows = (bars) => bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])
async function answer(feed, { op = 'older', key, before, bars }) {
  try {
    if (op === 'warm') { feed.prime(key); return { warmed: await feed.edgeWarm(key) } }
    const got = op === 'window' ? await feed.windowBars(key, { bars, newest: true }) : await feed.olderBars(key, before, { bars })
    return got && { ...got, bars: rows(got.bars), ...(got.newest ? { newest: rows(got.newest) } : {}) }
  } catch (e) { return { error: `${e.name}: ${e.message}` } }
}
/** `prime` answers nobody: wait until the page asks nothing more. */
async function quiet({ asked }) {
  for (let n = -1; n !== asked.length;) { n = asked.length; await new Promise((r) => setTimeout(r, 100)) }
}

const [, , jobFile, outFile] = process.argv
const job = JSON.parse(readFileSync(jobFile, 'utf8'))
const out = {}
const kept = { at: {}, page: null }
for (const { name, dir, now, asks } of job.phases) {
  const page = openPage({ dir, now })
  const got = {}
  for (const a of asks) got[a.id] = await answer(page.feed, a)
  await quiet(page)
  Object.assign(kept.at, { dir, now })
  kept.page ??= openPage(kept.at)
  kept.page.asked.length = 0
  const open = {}
  for (const a of job.open) open[a.id] = await answer(kept.page.feed, a)
  out[name] = { got, asked: page.asked, open: { got: open, asked: [...kept.page.asked] } }
}
writeFileSync(outFile, JSON.stringify(out))
