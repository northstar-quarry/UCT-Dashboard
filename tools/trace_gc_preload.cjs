// Records how much JS heap is still alive after each FULL (major) garbage collection, for every Node
// process of the frontend build. CI's notebook-bytes job loads it with NODE_OPTIONS=--require and names
// the log in UCT_BUILD_HEAP_LOG; tools/build_heap.py reads the largest value as the build's real need.
//
// Why not --trace-gc: Node refuses it inside NODE_OPTIONS (exit 9), `npm run build` starts several node
// processes so a command-line flag reaches only one, and its lines would flood the job log.
// Why not peak RSS: V8 grows the heap toward whatever cap it has before collecting, so peak memory
// measures the CAP (first CI run: 95 % of 6144 for a build that needed ~3.9 GB).
//
// ⛔⛔ (2026-11-29) THE HEAP IS READ BY V8 AT THE END OF EACH GC, NEVER LATER. Until today this read
// `v8.getHeapStatistics()` inside a PerformanceObserver callback: GC entries are delivered ASYNCHRONOUSLY, so
// the reading was the live heap PLUS everything the busy build allocated between the collection and the
// callback. The same master code measured 4,424 / 4,500 / 4,510 / 4,511 / 4,512 / 4,536 / 4,667 / 4,686 /
// 4,946 MB (runs 46271811993 .. 46283815221), and PRs that touched no build input tripped the 80 % alarm
// (5,032 MB, 46283892636). `v8.GCProfiler` (Node >= 18.15) records V8's own heap statistics AFTER each GC,
// in the GC: `afterGC.heapStatistics.usedHeapSize` of every MarkSweepCompact is exactly "still live after a
// full collection". Written once, on exit (stop() is synchronous). The observer stays as the fallback for a
// Node without the profiler, and says so in the log.
const out = process.env.UCT_BUILD_HEAP_LOG
if (out) {
  const fs = require('fs')
  const v8 = require('v8')
  const MB = 1048576
  if (typeof v8.GCProfiler === 'function') {
    const profiler = new v8.GCProfiler()
    profiler.start()
    process.on('exit', () => {
      let lines = ''
      try {
        const data = profiler.stop()
        for (const s of (data && data.statistics) || []) {
          if (s.gcType !== 'MarkSweepCompact') continue
          const live = s.afterGC && s.afterGC.heapStatistics && s.afterGC.heapStatistics.usedHeapSize
          if (Number.isFinite(live)) lines += `major-gc live ${(live / MB).toFixed(1)} MB pid ${process.pid}\n`
        }
      } catch (e) {
        lines += `gc-profiler failed ${String(e && e.message).slice(0, 80)} pid ${process.pid}\n`
      }
      if (lines) fs.appendFileSync(out, lines)
    })
  } else {
    const { PerformanceObserver, constants } = require('perf_hooks')
    fs.appendFileSync(out, `gc-observer fallback (no v8.GCProfiler): readings include post-GC allocation pid ${process.pid}\n`)
    const record = (entries) => {
      for (const e of entries) {
        if (e.detail && e.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
          const live = v8.getHeapStatistics().used_heap_size / MB
          fs.appendFileSync(out, `major-gc live ${live.toFixed(1)} MB pid ${process.pid}\n`)
        }
      }
    }
    const obs = new PerformanceObserver((list) => record(list.getEntries()))
    obs.observe({ entryTypes: ['gc'] })
    // GC events are delivered asynchronously: a process that ends in a synchronous burst would lose its
    // last ones. Take whatever is still queued on the way out.
    process.on('exit', () => record(obs.takeRecords()))
  }
}
