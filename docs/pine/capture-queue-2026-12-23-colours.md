# Capture queue: colours, 2026-12-23

Two scripts of our own, both for a daily chart (RDDT, or any stock with some hundred bars). Nothing in this file is measured yet.

| script | what it settles | waiting on it |
|---|---|---|
| `tools/visual_conformance/probes/hist-check-100.pine` (v6) | a1-a7: what `color.new(na, 50)` and `color.new(na, na)` are (`na`, or a colour), and `color.new(c, na)`; the box, the line and the label on the last bar drawn with one | refused by name today (`color.new` takes a colour); two collected scripts write a border as `color.new(na, na)` |
| the same | b1-b7: a colour carried by `fixnan` and by a weekly request, alone and in a bracket list | served as the reference describes (`fixnan` and `request.security` hand back the type they are given); the capture checks the values |
| the same | c1-c6: a colour handed on by a function's untyped parameter, a tuple and a `switch` of tuples | the same |
| `tools/visual_conformance/probes/hist-check-101.pine` (v3) | a name born `na` and given colours afterwards (`c := na(c[1]) ? white : c[1]`), read back by `==` and `na()`, and painted by `fill`, `bgcolor` and `barcolor` | served; the capture checks the values |
