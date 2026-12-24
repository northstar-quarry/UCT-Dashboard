# Capture queue: small built-ins, 2026-12-23

ANSWERED the same day (NYSE:RDDT 1D). The scripts are `tools/visual_conformance/probes/hist-check-{64..69}.pine`. 64, 65 and 66
are captures (`tests/fixtures/vendor/harness/hist-check-{64,65,66}-rddt-1d-2026-12-22.json`). 67 and 68 were read on the page,
one input value at a time, and 69 does not compile, so those three have no capture file: what was read is written here.
Engine 141 serves 64 to 68; `runtime/__tests__/smallBuiltinReadings.test.js` holds every value.

| script | question | answer |
|---|---|---|
| 64 | Which instant does a date text name when it carries an offset, a month name, or no zone? | Every text compiled, in `timestamp()` and in `input.time(timestamp())`. `UTC-5` and `GMT+2` are read as written (east is +), one-digit hours, full month names, capitals and a month standing first are read, and no zone is UTC, not the exchange's. |
| 65 | `timestamp("2025-06-31 23:59")` | 1 July 2025 23:59 UTC: the day is counted on into the next month, no error |
| 66 | `sort(…, sort_field = "v")` over ids 1 to 8 with 5, 3, 5, na, 3, 9, na, 5 | ascending 2 5 1 3 8 6 4 7, descending 4 7 6 1 3 8 2 5, order left out = ascending: equal values keep their order both ways, `na` is last ascending and first descending |
| 67 | `array.min(a, n)` / `array.max(a, n)` over `5, na, 1, 3, 3` | n = 0: 1 / 5. n = 2: 3 / 3. n = 3: 5 / 1. n = 4, past the four values and inside the array: 5 / 1, the last one. n = `na`: as 0. n = 5 and n = -1: run error RE10045 on bar 0, "In 'array.min()' function. Index 5 is out of bounds, array size is 5." |
| 68 | A length of 0 | In an arm that is not taken it raises nothing (`n == 0 ? ta.cum(volume) : math.sum(volume, n)` is the running total). Where it runs: RE10001 on bar 0, "Invalid value of the 'length' argument (0) in the 'sum' function. It must be > 0." (`ta.atr` names `'atr'->'rma'`). |
| 69 | Fewer names than the function gives back | Does not compile: "The quantities of tuple elements on each side of the assignment operator do not match. The right side has 3 but the left side has 2." It stays refused by name. |

Not read, and stopped by name: a day two or more past the end of its month (30 and 31 February), a fractional `nth`, any `nth` in an empty array, `sort_field` naming a field of text.
