# Capture queue: colours, 2026-12-23

Six scripts of our own for a daily chart (RDDT). ALL ANSWERED, and served in engine 143.

## Answered: `hist-check-100-rddt-1d-2026-12-23.json` (v6), `hist-check-101-rddt-1d-2026-12-23.json` (v3)

| lines | reading |
|---|---|
| 100 a1-a3 | `color.new(na, 50)` and `color.new(na, na)` are `na` |
| 100 a4, a5 | `color.new(cut, 50)` where `cut` is `up ? colour : na` is NOT `na` on the bars `cut` is: red, green and blue read 0 and the transparency 50, a half-transparent black |
| 100 a6, a7 | `color.new(c, na)` is still `c`, at transparency 100 |
| 100 b1-b7 | a colour carried by `fixnan`, by a weekly request and by a request for a bracket list is that colour, transparency included; `color.t(na)` is 100 |
| 100 c1-c6 | a colour handed on by an untyped parameter, a tuple and a `switch` of tuples is that colour |
| 101 | a v3 name born `na` holds the colours it is given afterwards, compares with `==` and paints |

## Answered: `hist-check-102` (v6), `-103` (v4), `-104` (v5), `-105` (v6), all `-rddt-1d-2026-12-23.json`

**A colour that is `na`, given a transparency, is BLACK at that transparency, and TradingView paints it**: background, bars, a line, a
fill, a box's border and its inside (102, 103, 104).

| lines | reading |
|---|---|
| 102 a1-a6, b1 | so for a name that is `na` for good, a `var`, a `varip`, one a setting or the timeframe makes `na`, a past value, and a parameter handed such a name |
| 102 a8, a9 | `color.new(x, na)` is transparency 100, and its red, green and blue are 0 where `x` is `na` |
| 102 b3, b4 | `color.rgb` with a `na` channel has 0 there; with a `na` transparency it is transparency 100 |
| 102 b5, b6, 104 a8 | `color.from_gradient` with an end that is `na` blends with a colour nothing is seen of; with a `na` value nothing is seen |
| 103 a5, 104 a1, a5 | v4 and v5: `color.new(na, 50)` written out is black as well |
| 100 a1-a3, 105 a1, a7 | v6 alone: written out (`na`, `color(na)`, `color.new(na, 50)`) it stays `na` |
| 102 b2, 105 a5 | v6: and so it does handed to a parameter written without a type, also behind a second name |
| 105 a2-a4, a6 | v6: one arm of `?:`, and a `color c` parameter, are black |
| 103 | v4: `transp = 50` beside a colour that is `na` leaves it `na`: nothing is painted |

Refused by name: v6, a written `na` handed to a parameter without a type (102 b2, 105 a5). Not served: v4 `bgcolor(color.new(c, 50))`
with no `transp` (103 `bg`: the style's 90 stands beside the colour's own 50, and no reading shows the picture).
