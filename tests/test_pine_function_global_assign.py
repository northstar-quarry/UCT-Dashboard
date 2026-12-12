"""(2026-12-10, slice drawing_set-002, refused `pine:state` on two rigs) A Pine function cannot reassign a variable
declared outside it: TradingView does not compile `lastY := y` inside `addLeg(...) =>`, and UCT's translator cannot
follow it (the column is blank). `pine_authoring.compile_problem` names it, so the lane sends the script back once with
how to write it: the reassignment inline in the `if` block, or the new values returned from the function."""
from api.services import pine_authoring as pa

ZIGZAG = '''//@version=5
indicator("Zigzag", overlay=true)
ph = ta.pivothigh(high, 5, 5)
var float lastY = na
var int lastX = na
var line[] legs = array.new_line(0)
addLeg(int x, float y) =>
    if not na(lastX)
        array.push(legs, line.new(lastX, lastY, x, y))
    lastX := x
    lastY := y
if not na(ph)
    addLeg(bar_index - 5, ph)
plot(lastY, "Last swing")
'''


def test_THE_FINDING_a_function_that_reassigns_a_global_does_not_compile():
    why = pa.compile_problem(ZIGZAG)
    assert why and "`addLeg`" in why and "`lastX`" in why and "`lastY`" in why
    assert "inline" in why and "return" in why


def test_CONTROL_what_a_function_may_do():
    local = ZIGZAG.replace("    lastX := x\n    lastY := y\n", "    lastY = y\n    lastY := lastY + 1\n    lastY\n")
    assert pa.compile_problem(local) is None                                  # its own local (shadowing a global's name), reassigned
    inline = ZIGZAG.replace("    lastX := x\n    lastY := y\n", "    x\n").replace(
        "    addLeg(bar_index - 5, ph)\n", "    addLeg(bar_index - 5, ph)\n    lastX := bar_index - 5\n    lastY := ph\n")
    assert pa.compile_problem(inline) is None                                 # the reassignment inline, at the call
    method = ZIGZAG.replace("    lastX := x\n    lastY := y\n", "    p = Pt.new()\n    p.lastX := x\n    x\n")
    assert pa.compile_problem(method.replace("ph = ta", "type Pt\n    int lastX\nph = ta")) is None   # a field named like a global is not that global
