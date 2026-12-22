"""A CHOICE A SETTING OFFERS IS TRIED BEFORE THE MEMBER PICKS IT, AND ONLY ONE THAT DOES NOT WORK IS SAID.

(2026-12-22, rig grades of capability-N070 "let me pick the average type", both arms of every drive: "the self-check
only ran the default EMA path, so the newly added SMA/WMA/RMA/HMA/VWMA choices were never run on bars".) The check runs
a script with every setting at its default, so a choice setting (``{ type: 'choice', options: [...] }``, the prelude's
only list setting) was tried with one of its options. An option whose branch throws, or leaves the whole indicator
blank, shipped unseen and met the member the first time they opened the list.

`with_new_choices` runs the script once more per NEW option, that setting set to it and every other at its default:

* on a follow-up, new is an option of a choice setting the previous script did not have, or did not list under that
  setting; an unchanged setting means no run at all;
* on a first build, every option but the default is new (the same code: there is no previous script to list any);
* at most `CHOICE_RUNS_MAX` options a check, in the order the script lists them; the rest are not tried and nothing is
  said of them.

⛔ WHAT IS SAID. Nothing, when every option tried works: no count, no "checked", nothing rides the reply. An option that
does not work becomes one FINDING (`CODE`) per setting on the check's own verdict, so it takes the check's own road
(`script_js_conversation.js_turn`): the turn's one repair while a call fits, else the check's line (`off_line`) in the
member's terms, the setting by its label and the option by the text the member picks ("with `Average type` set to HMA
it draws nothing"). What the script threw is told to the repair alone (``Finding.detail``).

⛔ WHAT COUNTS AS NOT WORKING, each chosen so a working option is never named:

* THROWS: the run stops with the script's own error (`GUARD_RUN`) or a mistake the sandbox names (`THROW_GUARDS`). A read
  the check cannot supply, a deadline, a drawing cap: not counted, the option is left alone.
* DRAWS NOTHING: no visible output has a value or fires on any bar and nothing is drawn, where the default run plots a
  line. Left alone: a script with a fixed level (it always shows), a default that only marks (a signal may be rare by
  design), an option that reads as "show nothing" (`_OFF_OPTION`), and a blank that does not hold on the chart's
  longer history (a long lookback is not a fault of the option).

Bounded: skipped after a check slower than `door_selfcheck_followup.CHECK_TOO_SLOW_S`, and its worker is left behind
at `CHOICES_CEILING_S`, so the check, the follow-up comparison and these runs stay inside `CHECK_CEILING_S` together.
No model call. Kill switch: ``DOOR_FOLLOWUP_CHOICES=off`` (``followup``: follow-up turns only).
"""
from __future__ import annotations

import contextvars
import os
import re
import threading
import time
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

ENV = "DOOR_FOLLOWUP_CHOICES"
CODE = "choice-fails"
#: the most options tried in one check, over all its choice settings
CHOICE_RUNS_MAX = 6
#: the longest these runs may hold a turn; past it only what has been found so far is kept
CHOICES_CEILING_S = 4.0
#: the options one sentence names; the rest are counted
OPTIONS_SAID_MAX = 3
#: the sandbox's own names for a mistake of the program on this path (never its drawing caps: a count on this run's bars)
THROW_GUARDS = ("script:output", "script:object", "script:colour")
#: an option that asks for nothing to be shown: its blank chart is what the member picked
_OFF_OPTION = re.compile(r"^\W*(?:none|off|no|hid(?:e|den)|disabled?|nothing|blank|invisible|n/?a)\b", re.I)
#: the outputs that show only on the bars they fire on
_FIRES = ("marker", "background", "arrow", "barcolor")
#: the bars the previous script is run on: only its settings are read from that run
_SETTINGS_BARS = 30


def mode() -> str:
    """``off``, ``followup`` (follow-up turns only) or ``on`` (the default, and anything unrecognised)."""
    try:
        said = (os.environ.get(ENV) or "on").strip().lower()
    except Exception:                                  # noqa: BLE001
        return "on"
    if said in ("0", "off", "false", "no"):
        return "off"
    return "followup" if said in ("followup", "follow-up", "edit", "edits") else "on"


def choice_settings(meta: Any) -> Dict[str, Dict[str, Any]]:
    """The choice settings a run declares: ``{key: {options, default, label}}``, in the script's order."""
    inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
    out: Dict[str, Dict[str, Any]] = {}
    for key, spec in (inputs.items() if isinstance(inputs, Mapping) else ()):
        if not isinstance(spec, Mapping) or spec.get("type") != "choice" or not isinstance(spec.get("options"), list):
            continue
        options = list(dict.fromkeys(o for o in spec["options"] if isinstance(o, str) and o.strip()))
        label = spec.get("label")
        out[str(key)] = {"options": options, "default": spec.get("default"),
                         "label": label.strip() if isinstance(label, str) else ""}
    return out


def new_options(now: Mapping[str, Mapping[str, Any]],
                before: Optional[Mapping[str, Mapping[str, Any]]]) -> List[Tuple[str, str]]:
    """The ``(setting, option)`` pairs to try, at most `CHOICE_RUNS_MAX`: each option of ``now`` that is not its
    setting's default and that ``before`` (the previous script's choice settings; None on a first build) did not list
    under the same setting. Each different option comes first, once, spread over the settings that list it (two lines
    that each got the same five averages: all five are tried before any is tried a second time), then the rest in the
    script's order."""
    pairs: List[Tuple[str, str]] = []
    for key, spec in now.items():
        had = set((before or {}).get(key, {}).get("options") or ())
        pairs += [(key, o) for o in spec["options"] if o != spec["default"] and o not in had]
    picked: Dict[str, int] = {}
    once: List[Tuple[str, str]] = []
    for option in dict.fromkeys(o for _k, o in pairs):
        key = min((k for k, o in pairs if o == option), key=lambda k: picked.get(k, 0))
        picked[key] = picked.get(key, 0) + 1
        once.append((key, option))
    ordered = once + [p for p in pairs if p not in once]
    return ordered[:CHOICE_RUNS_MAX]


def _plots_a_line(run: Mapping[str, Any]) -> bool:
    from api.services import door_self_verify as dsv
    cols = run.get("columns") or {}
    return any(not spec.get("hidden") and str(spec.get("type", "line")) in dsv.LINE_TYPES and dsv._finite(cols.get(key))
               for key, spec in dsv._outputs(run.get("meta") or {}).items())


def shows_something(run: Mapping[str, Any]) -> bool:
    """Does this run put anything on the chart: a visible output with a value or a fire on some bar, a fixed level, or a
    drawing? What cannot be read counts as showing: only a run that is plainly blank is called blank."""
    from api.services import door_self_verify as dsv
    try:
        cols = run.get("columns") or {}
        if int((run.get("drawings") or {}).get("count") or 0):
            return True
        outputs = dsv._outputs(run.get("meta") or {})
        if not outputs:
            return True
        for key, spec in outputs.items():
            if spec.get("hidden"):
                continue
            kind = str(spec.get("type", "line"))
            if kind == "hline":
                return True
            # (a marker, a shading or a bar colour that is 0 on every bar has a value on each and shows on none)
            if dsv._fired(cols.get(key)) if kind in _FIRES else dsv._finite(cols.get(key)):
                return True
        return False
    except Exception:                                  # noqa: BLE001
        return True


def _plain(text: Any) -> bool:
    from api.services import door_self_verify as dsv
    return isinstance(text, str) and bool(text.strip()) and "`" not in text and not dsv._RAW_NAME.search(text)


def _listed(options: Sequence[str]) -> str:
    """The options as a member reads them in the list, or how many when one is not a word they would say."""
    if not all(_plain(o) for o in options):
        return "one of its choices" if len(options) == 1 else f"{len(options)} of its choices"
    said = list(options[:OPTIONS_SAID_MAX])
    more = len(options) - len(said)
    if more > 0:
        return ", ".join(said) + f" or {more} more"
    return said[0] if len(said) == 1 else ", ".join(said[:-1]) + " or " + said[-1]


def sentence(label: str, threw: Sequence[str], blank: Sequence[str]) -> str:
    """The plain fact of one setting's options that do not work, read by the member and by the repair alike."""
    name = f"`{label}`" if _plain(label) else "one of its settings"
    if threw and blank:
        return (f"with {name} set to {_listed(threw)} it stops with an error, and set to {_listed(blank)} "
                "it draws nothing")
    if threw:
        return f"with {name} set to {_listed(threw)} it stops with an error and draws nothing"
    return f"with {name} set to {_listed(blank)} it draws nothing"


def _detail(key: str, spec: Mapping[str, Any], threw: Mapping[str, str], blank: Sequence[str]) -> str:
    """What only the repair is told: the setting and options as the code spells them, and what each one did."""
    said = [f"bar.input.{key} = {o!r} threw: {why}" for o, why in threw.items()]
    said += [f"bar.input.{key} = {o!r} left every output empty on every bar and drew nothing" for o in blank]
    return ("The script was run again with one option of a choice setting at a time and the other settings at their "
            "defaults. " + "; ".join(said) + f". The default ({spec.get('default')!r}) runs and draws. Every option a "
            "choice setting lists must compute and draw: handle each listed option in compute with the helper that "
            "matches it, never remove an option to make this pass, and leave the default's result as it is.")


def failing(source: str, base: Mapping[str, Any], pairs: Sequence[Tuple[str, str]], run: Any, longer: Any = None,
            deadline: Optional[float] = None, found: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Dict[str, Any]]:
    """Try each ``(setting, option)``: ``{setting: {"threw": {option: why}, "blank": [option]}}`` of those that do not
    work (see the module's note). ``run(inputs) -> the run`` on the bars ``base`` (the default run) is of, raising the
    sandbox's `ScriptRefused`; ``longer(inputs)`` the same on the chart's longer history (None where there is none).
    Nothing is started past ``deadline`` (`time.monotonic`). ``found`` is filled as it goes, for a caller that stops
    waiting. Never raises."""
    from api.services import door_self_verify as dsv
    from api.services import script_server_lane as ssl
    found = found if found is not None else {}
    try:
        judged = _plots_a_line(base) and not any(
            str(s.get("type")) == "hline" and not s.get("hidden") for s in dsv._outputs(base.get("meta") or {}).values())
        for key, option in pairs:
            if deadline is not None and time.monotonic() >= deadline:
                break
            try:
                got = run({key: option})
            except ssl.ScriptRefused as refused:
                if refused.guard == ssl.GUARD_RUN or refused.guard in THROW_GUARDS:
                    why = dsv.whole_sentences(str(refused.sentence).split("\n", 1)[0], 200)
                    found.setdefault(key, {"threw": {}, "blank": []})["threw"][option] = why
                continue
            except Exception:                          # noqa: BLE001 -- a read not in hand, or anything else: left alone
                continue
            if not judged or _OFF_OPTION.match(option) or not isinstance(got, Mapping) or shows_something(got):
                continue
            if longer is not None:                     # a blank is confirmed on the chart's longer history
                if deadline is not None and time.monotonic() >= deadline:
                    break
                try:
                    again = longer({key: option})
                except Exception:                      # noqa: BLE001 -- not confirmed: not said
                    continue
                if again is not None and shows_something(again):
                    continue                           # (None: the bars already read are the whole listing)
            found.setdefault(key, {"threw": {}, "blank": []})["blank"].append(option)
    except Exception:                                  # noqa: BLE001
        pass
    return found


def findings_of(found: Mapping[str, Mapping[str, Any]], settings: Mapping[str, Mapping[str, Any]]) -> List[Any]:
    """One finding per setting with an option that does not work, a setting with an option that throws first."""
    from api.services import door_self_verify as dsv
    out = []
    for key, bad in sorted(found.items(), key=lambda kv: not kv[1].get("threw")):
        threw, blank, spec = dict(bad.get("threw") or {}), list(bad.get("blank") or []), settings.get(key) or {}
        if threw or blank:
            out.append(dsv.Finding(CODE, key, sentence(str(spec.get("label") or ""), list(threw), blank),
                                   detail=_detail(key, spec, threw, blank)))
    return out


def with_new_choices(verdict: Any, source: Any, prior_source: Any) -> Any:
    """``verdict`` (the check of ``source``) with a finding for each choice setting one of whose NEW options does not
    work (the module's note). The verdict as it was when switched off, when the check did not run, stopped with an
    error, read nothing for a declared read or was slow, when no option is new, and when every option tried works.
    Never raises."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import door_selfcheck_followup as fu
        from api.services import script_server_lane as ssl
        on = mode()
        prior = prior_source if isinstance(prior_source, str) and prior_source.strip() else None
        if (on == "off" or (on == "followup" and prior is None) or not isinstance(verdict, dsv.Verdict)
                or not verdict.ran or not isinstance(source, str) or (prior is not None and prior.strip() == source.strip())
                or any(f.code in ("runtime-error", "chart-refuses") for f in verdict.findings)
                or verdict.facts.get("unread") or verdict.seconds > fu.CHECK_TOO_SLOW_S
                or not re.search(r"\bchoice\b", source)):
            return verdict
        facts = verdict.facts
        sym, tf = facts.get("sym"), facts.get("tf")
        deadline = time.monotonic() + CHOICES_CEILING_S
        found: Dict[str, Dict[str, Any]] = {}
        state: Dict[str, Any] = {}

        def work() -> None:
            rows = fu._rows(facts)
            supply = dsv.js_supply(source, sym, tf) if rows is not None and not dsv.BUILT_READ_LIST.search(source) else None
            if supply is None:
                return
            given = {**supply(rows), "ticker": sym}
            base = ssl.run(source, rows, **given)
            settings = choice_settings(base.get("meta"))
            if not settings:
                return
            before = None
            if prior is not None:
                was = fu._run(prior, rows[-_SETTINGS_BARS:], sym, tf)
                if was is None:
                    return                             # the previous script's settings cannot be read: nothing is new
                before = choice_settings(was.get("meta"))
            pairs = new_options(settings, before)
            if not pairs:
                return
            state["settings"], state["tried"] = settings, len(pairs)
            held: Dict[str, Any] = {}

            def longer(inputs: Mapping[str, Any]) -> Any:
                if "rows" not in held:
                    more = dsv.read_history(sym, tf, dsv.confirm_cap(tf))
                    held["rows"] = more if len(more) > len(rows) else None
                    held["given"] = {**supply(more), "ticker": sym} if held["rows"] else None
                if held["rows"] is None:
                    return None                        # the check's bars are the whole listing: its blank stands
                return ssl.run(source, held["rows"], inputs=inputs, **held["given"])

            failing(source, base, pairs, lambda inputs: ssl.run(source, rows, inputs=inputs, **given),
                    longer, deadline, found)
            state["done"] = True

        def guarded() -> None:
            try:
                work()
            except Exception:                          # noqa: BLE001 -- a run that cannot be made finds nothing
                pass

        worker = threading.Thread(target=contextvars.copy_context().run, args=(guarded,), name="door-choices",
                                  daemon=True)
        worker.start()
        worker.join(CHOICES_CEILING_S + 0.25)
        if not state.get("settings"):
            return verdict
        snapshot = {k: {"threw": dict(v["threw"]), "blank": list(v["blank"])} for k, v in list(found.items())}
        added = findings_of(snapshot, state["settings"])
        verdict.facts = {**facts, "choices": {"tried": int(state.get("tried") or 0), "failing": len(added)}}
        if added:
            verdict.findings = list(verdict.findings) + added
    except Exception:                                  # noqa: BLE001 -- the verdict as the check made it
        pass
    return verdict
