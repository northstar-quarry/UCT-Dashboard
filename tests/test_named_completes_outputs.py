"""(2026-12-06, coordinator ruling on stability C0101) A named indicator draws exactly its catalogue outputs, the ones
TradingView draws by default: "add Positive Volume Index" is the index AND its 255-bar signal line, whatever the model
picked. `definition_conversation.complete_named_outputs`. And "label each change" is the line plus its labels (A0032)."""
import copy

from api.services import definition_conversation as dconv
from api.services import house_conventions as hc
from api.services import named_indicators as ni

PVI = ni.entry("positive_volume_index")


def _envelope(keys, entry=PVI, values=None):
    at = values or ni.defaults(entry)
    outs = [{"key": o["key"], "label": o["label"], "tree": ni.tree_at(o, at)} for o in entry["outputs"] if o["key"] in keys]
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change",
            "ops": [{"op": "create", "name": entry["name"], "placement": entry["placement"], "primary": keys[0], "outputs": outs}]}


def test_the_index_alone_is_completed_with_its_signal_line_and_the_door_says_so():
    env, notes = dconv.complete_named_outputs(_envelope(["pvi"]), [PVI])
    outs = env["ops"][0]["outputs"]
    assert [o["key"] for o in outs] == ["pvi", "signal"]
    assert outs[1]["tree"] == ni.tree_at(PVI["outputs"][1], ni.defaults(PVI))
    assert notes and "Signal" in notes[0]["text"] and notes[0]["output"] == "signal"


def test_a_complete_build_is_left_as_it_is():
    env = _envelope(["pvi", "signal"])
    assert dconv.complete_named_outputs(copy.deepcopy(env), [PVI]) == (env, [])


def test_lines_asked_alone_a_members_own_number_or_two_names_are_left_to_the_model():
    env = _envelope(["pvi"])
    assert dconv.complete_named_outputs(env, [{**PVI, "lines_asked": ["pvi"]}])[1] == []
    own = _envelope(["signal"], values={"signal": 100})
    assert dconv.complete_named_outputs(own, [PVI])[1] == []
    assert dconv.complete_named_outputs(env, [PVI, ni.entry("negative_volume_index")])[1] == []


def test_label_each_change_is_the_line_and_its_labels_only():
    rule = next(r for cid, r in zip(hc.ids_for("label each change in X"), hc.conventions_for("label each change in X"))
                if cid == "label_changes")
    assert "no separate marker or mark series" in rule
    assert "NAMED indicator" in next(r for cid, r in zip(hc.ids_for("add PVI"), hc.conventions_for("add PVI"))
                                     if cid == "only_what_asked")


def test_a_line_named_by_its_label_is_that_line_alone():
    elder = ni.entry("elder_ray")
    env = _envelope(["bull"], entry=elder)
    assert dconv.complete_named_outputs(env, [elder], "show the Elder Ray bull power")[1] == []
    assert [o["key"] for o in dconv.complete_named_outputs(env, [elder], "show the Elder Ray")[0]["ops"][0]["outputs"]] == ["bull", "bear"]
