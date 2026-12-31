#!/usr/bin/env node
// (2026-12-30) THE PAGE'S OWN COUNT OF A PASS, BESIDE THE RIG'S STOPWATCH. A member's page counts its chart switches by itself
// (app/src/lib/switchSpeed.js: how long until the picture, and until the picture AND its current candle) and the daily report is
// built from nothing else. Is that count right? In a pass with --stream-log=1 the rig keeps every report the page takes and what is
// left at the end (rig.mjs out.pageCount); this prints it beside what live_after_switch.mjs reads frame by frame of the same presses.
//   node scripts/proofs/speed-rig/page_count.mjs <a pass's .json, or a folder of them>
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readRun, TFS, wall } from './live_after_switch.mjs'

/** Runs before the page's own scripts: whatever the page takes of its counts (lib/perfBeacon.js, once a report is queued) is kept. */
export const PAGE_COUNT_JS = `(()=>{let real=null;const kept=window.__pageCountKept=[];Object.defineProperty(window,'__uctSwitchSpeed',{configurable:true,enumerable:true,
get(){return real},set(v){if(v&&typeof v.take==='function'){const take=v.take;v.take=()=>{const r=take();if(r)kept.push(r);return r}}real=v}})})()`
/** ...and at the end of the pass: those and the rest. */
export const PAGE_COUNT_READ = `({kept:window.__pageCountKept||[],rest:(()=>{try{return window.__uctSwitchSpeed.peek()}catch{return null}})()})`

// (app/src/lib/switchSpeed.js: SWITCH_BUCKET_EDGES_MS, SWITCH_LIVE; the press names by their place in SWITCH_TRIGGERS)
const EDGES = [16, 25, 33, 40, 50, 60, 100, 150, 250, 500]
const LIVE = ['picture', 'candle', 'quiet', 'left']
const bucket = (ms) => { const i = EDGES.findIndex((e) => ms < e); return i < 0 ? EDGES.length : i }
const under = (n, ms) => n.slice(0, EDGES.indexOf(ms) + 1).reduce((a, b) => a + b, 0)
const sum = (n) => n.reduce((a, b) => a + b, 0)

/** { 'regular' | 'extended': { picture: [n0..n10], candle: [...], quiet, left } } of the reports `c` ({ kept, rest }). */
export function pageRows(c) {
  const out = {}
  for (const r of [...(c?.kept || []), c?.rest].filter(Boolean)) for (const [, rth, what, ...n] of r.live || []) {
    const o = (out[rth ? 'regular' : 'extended'] ??= Object.fromEntries(LIVE.map((k) => [k, Array(11).fill(0)])))
    n.forEach((x, i) => { o[LIVE[what]][i] += x })
  }
  return out
}
/** The same as the rig saw it, frame by frame: `presses` of the pass's .jump.json, `tfs` the board's charts. A press counts when its
 *  LAST chart has it, as the page counts it. */
export function rigRows(presses, tfs) {
  const rows = readRun(presses, tfs), o = { picture: Array(11).fill(0), candle: Array(11).fill(0), never: 0 }
  let at = 0
  for (const p of presses) {
    const n = p.dir === 'tf' ? (Number(p.tf) > 0 ? 1 : 0) : tfs.length
    const mine = rows.slice(at, at + n)
    at += n
    if (!mine.length) continue
    const last = (k) => Math.max(...mine.map((r) => (r.why || r[k] == null ? Infinity : r[k])))
    if (Number.isFinite(last('shown'))) o.picture[bucket(last('shown'))]++
    if (Number.isFinite(last('current'))) o.candle[bucket(last('current'))]++; else o.never++
  }
  return o
}
function selfCheck() {
  const n = (i) => Array.from({ length: 11 }, (_, k) => (k === i ? 1 : 0))
  const got = pageRows({ kept: [{ live: [[0, 1, 0, ...n(0)], [0, 1, 1, ...n(3)]] }, null], rest: { live: [[0, 1, 0, ...n(10)], [1, 0, 2, ...n(10)]] } })
  if (under(got.regular.picture, 60) !== 1 || sum(got.regular.picture) !== 2 || got.regular.candle[3] !== 1 || sum(got.extended.quiet) !== 1) throw new Error(`self-check: the page's rows ${JSON.stringify(got)}`)
  if ([15.9, 16, 59, 60, 499, 500].map(bucket).join() !== '0,1,5,6,9,10') throw new Error('self-check: the edges')
  const window = {}
  new Function('window', PAGE_COUNT_JS)(window)
  let left = { live: [1] }
  window.__uctSwitchSpeed = { take: () => { const r = left; left = null; return r }, peek: () => left }
  window.__uctSwitchSpeed.take(); window.__uctSwitchSpeed.take()
  if (JSON.stringify(new Function('window', `return ${PAGE_COUNT_READ}`)(window)) !== '{"kept":[{"live":[1]}],"rest":null}') throw new Error('self-check: what the page took is lost')
  const fr = (t, hs, nb) => ({ t, c: { 'flip-chart': { hs, nb } } }), T = 1800000000, W = wall(T * 1000)
  const press = { sym: 'QQQ', key: 1000, frames: [fr(990, 'OLD', [W, 50]), fr(1033, 'QQQ', [W, 400]), fr(1550, 'QQQ', [W, 401])], stream: [[950, 2, 'new', 'QQQ:5', ''], [990, 2, 'open'], [1540, 2, 'bar', 'QQQ', '5', T * 1000, 401, 0]] }
  const rig = rigRows([press], ['5'])
  if (rig.picture[3] !== 1 || rig.candle[10] !== 1 || rig.never !== 0) throw new Error(`self-check: the rig's rows ${JSON.stringify(rig)}`)
  console.log('page_count: ok')
}
const say = (n) => `${sum(n)} (${under(n, 60)} under 60, ${under(n, 250)} under 250; ${n.join(' ')})`

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-check')) { selfCheck(); process.exit(0) }
  const at = process.argv[2]
  const files = fs.statSync(at).isDirectory() ? fs.readdirSync(at, { recursive: true }).map((f) => path.join(at, String(f))).filter((f) => f.endsWith('.json') && !/\.(tf|jump)\.json$/.test(f)) : [at]
  for (const f of files.sort()) {
    let doc
    try { doc = JSON.parse(fs.readFileSync(f, 'utf8')) } catch { continue }
    if (!doc.pageCount) continue
    console.log(`\n${path.basename(f, '.json')}`)
    const page = pageRows(doc.pageCount)
    for (const [k, o] of Object.entries(page)) console.log(`  the page, ${k}: picture ${say(o.picture)}\n    and candle ${say(o.candle)}; nothing traded ${sum(o.quiet)}, left ${sum(o.left)}`)
    if (!Object.keys(page).length) console.log('  the page: no rows (a build without the count, or no moving chart)')
    let rig = null
    const board = (/LIVE-([a-z0-9]+)-/.exec(path.basename(f)) || [])[1]
    try { rig = rigRows(JSON.parse(fs.readFileSync(f.replace(/\.json$/, '.jump.json'), 'utf8')), TFS[board] || []) } catch (e) { console.log(`  the rig: not read (${e.message})`) }
    if (rig) console.log(`  the rig: picture ${say(rig.picture)}\n    and candle ${say(rig.candle)}; never within its watch ${rig.never}`)
  }
}
