# Capture queue: engine 126 (a request's symbol through a function, a loop over a map), 2026-12-22

What engine 126 serves on Pine's documented rule and no TradingView reading yet, and what it refuses until there is one.
Evidence: `docs/pine/evidence/2026-12-22-symbol-helper-map-loop/EVIDENCE.md`. Each probe is pasted on a stock's daily
chart; the readings are plot values, so no screenshot is needed.

| id | question | probe | engine today |
|---|---|---|---|
| Q-SHM-1 | Does `array.mode` give the SMALLEST of the values that tie, and what does it give for an `na` element and an empty array? | W6-A1 row M01 of `tools/visual_conformance/probes/vw-w6-array-members.pine` (written, not captured) | the smallest, on the reference's own sentence ("If there are several values with the same frequency, it returns the smallest value."); an `na` element and an empty array stop by name |
| Q-SHM-2 | What does `syminfo.ticker(symbol)` give for a prefixed symbol, an unprefixed one, a class share (`BRK.B`), and a modified ticker (`ticker.new(...)`)? | below | the text after the exchange prefix for a plain symbol fixed before the first bar; everything else is refused by name |
| Q-SHM-3 | In `for [k, v] in m`, is a key `put` during the walk reached, and is a key removed ahead of the walk still handed? | below | refused by name (`runtime:loop`) |
| Q-SHM-4 | `for v in m` over a map: the keys, the values, or a compile error? | below | refused by name |

```pine
//@version=6
indicator("Q-SHM-2")
plot(str.length(syminfo.ticker("NASDAQ:AAPL")), "prefixed")
plot(syminfo.ticker("NASDAQ:AAPL") == "AAPL" ? 1 : 0, "is AAPL")
plot(syminfo.ticker("AAPL") == "AAPL" ? 1 : 0, "unprefixed")
plot(syminfo.ticker("NYSE:BRK.B") == "BRK.B" ? 1 : 0, "class share")
plot(str.length(syminfo.ticker(ticker.new("NASDAQ", "AAPL", session.extended))), "modified")
```

```pine
//@version=6
indicator("Q-SHM-3")
m = map.new<string, float>()
m.put("a", 1)
m.put("b", 2)
m.put("c", 3)
int passes = 0
float order = 0
for [k, v] in m
    passes += 1
    order := order * 10 + v
    if k == "a"
        m.remove("b")
        m.put("d", 4)
plot(passes, "passes")
plot(order, "order")
```
