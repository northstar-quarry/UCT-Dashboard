# Phrase-reader freeze

**Owner decision (2026-11-28):** "Establish an enforceable architectural boundary against unnecessary new phrase-specific
routing rules. Allow narrowly justified safety fixes where needed, subject to AUDIT."

## The rule

The UCT Agent's deterministic phrase readers, its instant-path claims and its routing words may not grow. New
understanding goes through the model path: the catalog, the descriptions and the planner. It does not go into a new
regex, word list or `fast:` reader.

A CI rail enforces this. It runs inside the required Agent CI shards, because it lives under `app/src/agent`:

| File | What it holds |
|---|---|
| `app/src/agent/qa/phraseFreeze.baseline.json` | The bucket list, the ceilings (`metrics`) and the `exceptions` ledger. |
| `app/src/agent/qa/phraseFreeze.test.js` | The rail's unit tests and every static metric. Runs in about 1 s. |
| `app/src/agent/qa/phraseFreeze.routing.test.js` | The routing words a fully registered catalog arms. Runs in about 10 s, mostly the catalog import. |
| `app/src/agent/qa/phraseFreeze.js` | The counting: a comment-aware JS scanner, checked against acorn on every agent source file. |
| `app/src/agent/qa/phraseFreezeRatchet.mjs` | Lowers the ceilings. It never raises one. |

Every number under `metrics` is a ceiling:

- **Above a ceiling:** the test fails. The message lists each metric that grew and an exception entry, prefilled, that
  would cover it.
- **Below a ceiling:** the test passes and prints a reminder to ratchet the ceiling down.

## What is measured

### Reader buckets

The buckets are listed explicitly in the baseline:

| Bucket | Files |
|---|---|
| `phrases` | `app/src/agent/**/*Phrases*.{js,jsx,mjs}`, present or future. A new Phrases file starts at 0. |
| `deixis` | `deixis.js`, `spatialCheck.js`, `clickRef.js` |
| `instantPath` | `fastPath.js`, `multiChart.js`, `capabilities/multiChart.js`, `sideBySideWords.js` |
| `wordModules` | `copyIntent.js`, `whichWidget.js`, `compound.js`, `references.js`, `notDone.js`, `dateWords.js` |
| `followups` | `nlm1/followups.js`, `nlm1/followupOps.js` |
| `routing` | `routing.js` |
| `safetyRails` | `chartRail.js`, `stateRail.js`. These are not in the evidence pack's reader total, but they read words. Growth here is the AUDIT-exception path that the owner allowed for safety fixes. |

Each file in a bucket is measured on three things. Comments never count, and tests, `__fixtures__` and `testing/` are
ignored:

- **`lines`:** lines that carry code.
- **`literals`:** string, template and regex literals, so a new word in a list or a new regex counts. An action-id
  string such as `'stock.edgarFeed'` is a reference rather than a phrase, so it is not counted.
- **`alternatives`:** `|` characters inside literals. This counts a new branch in an existing regex, or in a regex
  source string.

Formatting changes are handled as follows:

- Re-indenting, blank lines and comment edits move nothing.
- Re-wrapping code onto more lines moves only `lines`. A rise in `lines` with no rise in `literals` or `alternatives` is
  reported as formatting and does not fail. Listing more action ids in a group behaves the same way.

A bucket entry that names one file must exist. A rename therefore fails until the new path is put in the bucket.

### Instant-path claims

The claims are counted in `app/src/agent/capabilities/**/*.js`, in code only (never in comments or strings):

- **`fast`:** `fast:` and `fast(` entries.
- **`fastWhole`:** `fastWhole: true`.

A new capability file starts at 0, so a new instant reader fails.

### Routing

The routing metrics are stored on `app/src/agent/routing.js`:

- **`groups`:** `GROUPS.length`.
- **`words` and `wordAlternatives`:** the `words` and `vocab` regexes of the bare module.
- **`registeredWords` and `registeredWordAlternatives`:** the same counts after every capability is registered (the
  capability-regression `ALL_KINDS`). A capability can arm its own regexes on an existing group, as the Terminal data
  waves do with their `*_ROUTE_WORDS`.

The routing v2 vocabulary is counted on `app/src/agent/nlm1/vocabulary.json`:

- **`terms`:** its terms plus its entities.

## A narrowly justified safety exception

A safety fix is a fix for a wrong-chart write, a silent drop or a destructive misread, where the model path cannot carry
the fix. If such a fix must add reader code, the same PR adds one entry per grown metric to the baseline's `exceptions`
array:

```json
{ "file": "app/src/agent/spatialCheck.js", "metric": "alternatives", "delta": 2,
  "reason": "safety: 'not the one I clicked' must exclude the click (wrong-chart write #3101); the model plan cannot see the click",
  "approvedBy": "AUDIT", "pr": 3120, "expires": "2026-12-31" }
```

Each field has a rule:

- **`file` and `metric`:** must be a tracked file and one of its metrics. An exception for one metric never covers
  another.
- **`delta`:** the exact allowed increase, as a positive integer. Anything past it fails.
- **`reason`:** at least 20 characters. It names the safety defect and says why the model path cannot carry the fix.
- **`approvedBy`:** exactly `"AUDIT"` or `"owner"`. AUDIT verifies it in review. An entry that names AUDIT without
  AUDIT's GO is a review NO-GO.
- **`pr`:** the PR number.
- **`expires`:** required, a real date (`YYYY-MM-DD`). An exception is temporary debt. After that day the entry is
  rejected: its delta stops applying, so the grown metric turns the rail red until the code is retired and the ceiling
  ratcheted down, or the exception is re-approved with a new date.
- **`date` and `note`:** optional.

**deixis.js is closed** (anti-creep, AUDIT 11-29; the record is the P0.2 freeze-debt and retirement plan):

- an exception on `app/src/agent/deixis.js` needs `"approvedBy": "owner"`; AUDIT alone is rejected;
- no NEW exception on deixis.js: only a PR on `phraseFreeze.js` `DEIXIS_GRANDFATHERED` may hold one (today #3303,
  expiring no later than 2026-12-21). Adding a PR to that list is a rail change that AUDIT and the owner review.

**A hard maximum for deixis.js and routing.js** (`HARD_MAX` in `phraseFreeze.js`, AUDIT 11-29):

| File | lines | literals | alternatives | routing metrics |
|---|---|---|---|---|
| `app/src/agent/deixis.js` (its pre-#3303 ceilings) | 1199 | 660 | 1515 | — |
| `app/src/agent/routing.js` (its ratcheted ceilings on master, 2026-11-29) | 537 | 520 | 2176 | groups 56, words 273, wordAlternatives 2189, registeredWords 567, registeredWordAlternatives 18393 |

- An INIT or re-init (`PHRASE_FREEZE_INIT=1`, or any write of the baseline) can never set a ceiling for these files above
  their `HARD_MAX`: the write is refused (`nextCeilings`). A ratchet only lowers, so it never trips it.
- A baseline whose ceiling for either file is above `HARD_MAX` (hand-edited, or re-initialised) fails the rail.
- Exceptions still apply **on top** of the ceiling, within their expiry (today #3303's grandfathered deixis.js ones). The
  cap bounds the ceiling, not an approved, temporary delta.
- Raising `HARD_MAX` is a rail change (a test pins its values), reviewed by AUDIT and the owner.

A malformed entry fails the rail, so it never applies silently.

Exceptions stay in the file as the ledger. The ceiling plus the exceptions is the limit.

## Ratchet down

When reader code shrinks, for example because a family retired behind its lane flag, lower the ceilings in the same PR:

```sh
cd app
node src/agent/qa/phraseFreezeRatchet.mjs
```

The script runs both test files in ratchet mode, one after the other:

- Every ceiling the code is now under is lowered to the measurement.
- A bucket file that was deleted is dropped from the baseline.
- It refuses under CI.
- It refuses while any metric is over its limit.
- It never raises a ceiling.

The first baseline was written once with `PHRASE_FREEZE_INIT=1`. AUDIT reviews any hand edit to `metrics` or `buckets`
the same way it reviews an exception.
