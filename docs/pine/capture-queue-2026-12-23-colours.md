# Capture queue: colours, 2026-12-23

Four scripts of our own for a daily chart (RDDT).

## Answered: `hist-check-100-rddt-1d-2026-12-23.json` (v6), `hist-check-101-rddt-1d-2026-12-23.json` (v3)

| lines | reading |
|---|---|
| 100 a1-a3 | `color.new(na, 50)` and `color.new(na, na)` are `na` |
| 100 a4, a5 | `color.new(cut, 50)` where `cut` is `up ? colour : na` is NOT `na` on the bars `cut` is: red, green and blue read 0 and the transparency 50, a half-transparent black |
| 100 a6, a7 | `color.new(c, na)` is still `c`, at transparency 100 |
| 100 b1-b7 | a colour carried by `fixnan`, by a weekly request and by a request for a bracket list is that colour, transparency included; `color.t(na)` is 100 |
| 100 c1-c6 | a colour handed on by an untyped parameter, a tuple and a `switch` of tuples is that colour |
| 101 | a v3 name born `na` holds the colours it is given afterwards, compares with `==` and paints |

## Waiting

| script | what it settles |
|---|---|
| `tools/visual_conformance/probes/hist-check-102.pine` (v6) | which `na` colours a transparency turns black (a name that is `na` for good, a `var`, a setting, the timeframe, a past value, a parameter), the same question for `color.rgb` and `color.from_gradient`, and what is painted: background, bars, two lines, a fill, a box |
| `tools/visual_conformance/probes/hist-check-103.pine` (v4) | the same in v4, and `transp =` beside a colour that is `na` on some bars |
