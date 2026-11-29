// Records how much JS heap is still alive after each FULL (major) garbage collection, for every Node
// process of the frontend build. CI's notebook-bytes job loads it with NODE_OPTIONS=--require and names
// the log in UCT_BUILD_HEAP_LOG; tools/build_heap.py reads the largest value as the build's real need.
//
// Why not --trace-gc: Node refuses it inside NODE_OPTIONS (exit 9), `npm run build` starts several node
// processes so a command-line flag reaches only one, and its lines would flood the job log.
// Why not peak RSS: V8 grows the heap toward whatever cap it has before collecting, so peak memory
// measures the CAP (first CI run: 95 % of 6144 for a build that needed ~3.9 GB).
const out = process.env.UCT_BUILD_HEAP_LOG
if (out) {
  const fs = require('fs')
  const v8 = require('v8')
  const { PerformanceObserver, constants } = require('perf_hooks')
  const record = (entries) => {
    for (const e of entries) {
      if (e.detail && e.detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
        const live = v8.getHeapStatistics().used_heap_size / 1048576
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
