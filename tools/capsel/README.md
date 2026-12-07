# Capability-selection analysis (2026-12-07): reproduction kit

This is an analysis branch only. It is not for merge, and nothing here gates CI: the vitest file skips itself unless
`CAPSEL_OUT` is set.

It reproduces the numbers in `C:/w/INVESTIGATION-CAPABILITY-SELECTION-1207.md` and the follow-up report.

```sh
cd app
# board (A), no widgets, as the first-call ratchet runs:
CAPSEL_OUT=/tmp/capsel.json npx vitest run src/agent/qa/zz_capsel.analysis.test.js
# board (B), every widget type on the board, plus the coverage set (branch agent/pl/first-call-coverage-groups):
CAPSEL_NAMES=all-widgets CAPSEL_COVERAGE=<path>/coverage-groups.json CAPSEL_OUT=/tmp/capsel-cov.json npx vitest run src/agent/qa/zz_capsel.analysis.test.js
cd ..
python tools/capsel/capsel_an.py /tmp/capsel-cov.json       # IN/OUT, causes, tools and bytes per call
python tools/capsel/capsel_an2.py /tmp/capsel-cov.json      # description overlap, BM25 / oracle baselines
python tools/capsel/capsel_uselines.py /tmp/capsel-cov.json app/src/agent/qa/groupUseLines.draft.json   # stage-1 group pick, with and without the use lines
```

- `coverage_cases.py` writes the coverage corpus.
- `groupUseLines.draft.json` is the DRAFT of the per-group use-when / not-when lines. It is not wired into any prompt
  or into `routing.js`.
- The harness never reads `sealed-v3.json`.
