"""THROWAWAY (never merged): each rule removed from a COPY of the module; the module's own tests must go red."""
import concurrent.futures as cf, os, pathlib, re, subprocess, sys, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
MOD, TESTS = "wm_basis_repair", "tests/test_wm_basis_repair.py"
S = (ROOT / "api/services" / (MOD + ".py")).read_text(encoding="utf-8").replace("\r\n", "\n")
PLUG = '''
import importlib.util, os, pathlib, sys
import api.services
spec = importlib.util.spec_from_file_location("api.services.%s", os.environ["MUT_SRC"])
m = importlib.util.module_from_spec(spec); sys.modules[spec.name] = m
spec.loader.exec_module(m)
m.LIST_FILE = type(m.LIST_FILE)(str(pathlib.Path(os.environ["MUT_ROOT"]) / "api/data" / pathlib.Path(str(m.LIST_FILE)).name))
api.services.%s = m
''' % (MOD, MOD)
M = [
 ("none (control)", None, None),
 ("the vendor is not asked", 'elif not near(ref, v):\n            why[key]', 'elif False:\n            why[key]'),
 ("a vendor near both decides", 'elif near(row, v):', 'elif False:'),
 ("an unread vendor is no row", 'if V is None:\n            n("vendor-unread", len(cands))\n            return [], counts, "vendor-unread" if scaled else None', 'if V is None:\n            V = {}\n            n("vendor-unread", len(cands))'),
 ("the list has no range", 'span_ok[0] <= key <= span_ok[1]', 'True'),
 ("the reviewed closes are not compared", 'not abs(float(refs[k][3]) / float(c) - 1.0) <= VENDOR_TOL for k, c in anchors', 'False for k, c in anchors'),
 ("a close the daily lacks is passed over", 'any(k not in refs or not', 'any(k in refs and not'),
 ("the list beats the vendor for everybody", '(v is None or key == begins\n                                                                                 or entry.get("over"))', 'True'),
 ("`over` does nothing in the row's own proof", '(v is None or key == begins\n                                                                                 or entry.get("over"))', '(v is None or key == begins)'),
 ("the vendor's first period is a whole one", '(v is None or key == begins\n                                                                                 or entry.get("over"))', '(v is None or entry.get("over"))'),
 ("...and the vendor alone proves it", 'and (key != begins or listed(key))', ''),
 ("the vendor's first day is not looked for", 'ask = line[max(0, line.index(min(ratio)) - 1)]', 'ask = min(ratio)'),
 ("a print is written on the list's word", 'if ratio[key] and (S in PROVEN_DAILY or (listed(key)', 'if (ratio[key] and S in PROVEN_DAILY or (listed(key)'),
 ("a proven daily's print is written", 'if ratio[key] and (S in PROVEN_DAILY or (listed(key)', 'if S in PROVEN_DAILY or ratio[key] and ((listed(key)'),
 ("no hold", '    if hold:\n', '    if False:\n'),
 ("an unreviewed ticker is mended", 'if scaled and span_ok is None and S not in PROVEN_DAILY:', 'if False:'),
 ("a print needs a review too", 'if scaled and span_ok is None and S not in PROVEN_DAILY:', 'if span_ok is None and S not in PROVEN_DAILY:'),
 ("the stored daily, not the served one", 'for r in bars_corrections.apply_rows(sym, "D", rows)', 'for r in rows'),
 ("the row is only moved by the ratio's volume", 'new = tuple(bs.stored_image(dict(zip("ohlcv", plan[key]))))', 'new = (*tuple(bs.stored_image(dict(zip("ohlcv", plan[key]))))[:4], stored[key][4])'),
 ("an incomplete print is made", 'if r is None and not whole[k] and k not in why', 'if False'),
 ("a holiday week at one ratio is left", 'if r is None and not whole[k] and k not in why', 'if not whole[k] and k not in why'),
 ("the period in progress is made", 'for k in line if k < k1 and not near(', 'for k in line if not near('),
 ("no stretch", '    for key, (a, b) in _sides(line, at).items():\n        if key not in why:', '    for key, (a, b) in _sides(line, at).items():\n        if key not in why or ratio[key] is None:'),
 ("a left period in the stretch does not hold the series", '            stays = stays or why[key]\n            continue\n        plan[key] = new', '            continue\n        plan[key] = new'),
 ("a period at another scale does not hold the series", 'if k is None and ratio[key] is None:', 'if k is None:'),
 ("a print outside holds the series", 'if k is None and ratio[key] is None:\n            continue ', 'if False:\n            continue '),
 ("an undone period goes with the stretch", 'if new is None or why[key] == "undone" or not backed(key, k):', 'if new is None or not backed(key, k):'),
 ("the stretch needs no proof of the scale", 'if new is None or why[key] == "undone" or not backed(key, k):', 'if new is None or why[key] == "undone":'),
 ("no guard", 'if _steps(after, refs, line) > _steps(stored, refs, line):', 'if False:'),
 ("the guard refuses as many", 'if _steps(after, refs, line) > _steps(stored, refs, line):', 'if _steps(after, refs, line) >= _steps(stored, refs, line) - 1:'),
 ("rows older than the daily are not looked at", 'elif not cut and older and not _same(', 'elif False and not _same('),
 ("a series left is not left", '    if stays:\n        n("refused", len(out))\n        return [], counts, stays\n', ''),
 ("steps go by closes only", 'for k in line for i in (0, 3)]', 'for k in line for i in (3,)]'),
 ("sides only look back", 'for side, keys in ((0, line), (1, line[::-1])):', 'for side, keys in ((0, line),):'),
 ("the junction's candle is not told apart", 'if on and all(_same(q[i], a)', 'if False and all(_same(q[i], a)'),
 ("a whole period keeps its own shape", '    if whole:\n        return k, ref\n', ''),
 ("a close on the daily's scale is moved", 'if abs(math.log(q[3])) < abs(math.log(q[3] / k)):', 'if False:'),
 ("a missed session's shape is lost", 'return k, ref if near(own, ref) else own', 'return k, ref'),
 ("the resample is not taken where it is the candle", 'return k, ref if near(own, ref) else own', 'return k, own'),
 ("one moved row: the rest is written", 'if kind == "basis":\n                            c.rollback()', 'if False:\n                            c.rollback()'),
 ("the names left are not kept", 'left.update({f"{sym}:{tf}": x for tf, x in why.items()})', 'pass'),
 ("a known ticker is read twice", '[s for s in todo if s not in set(known)]', 'todo'),
 ("the known are not first", 'todo = ahead + [s for s in todo if s not in set(known)]', 'todo, ahead = [s for s in todo if s not in set(known)] + ahead, []'),
 ("the place in the known list is lost", '{"first": int(st.get("first") or 0) + 1} if i < len(ahead) else {"cursor": sym}', '{"cursor": sym}'),
 ("another list is not another pass", '(st.get("rule") or "") != _rule(job):\n        return True', 'False:\n        return True'),
 ("another list counts on top", 'st.get("mode") != how or (st.get("rule") or "") != _rule(job) or', 'st.get("mode") != how or'),
 ("a finished pass never starts again", 'return (b - a).days >= RESCAN_DAYS', 'return False'),
 ("a finished pass starts again every night", 'return (b - a).days >= RESCAN_DAYS', 'return True'),
 ("an undo is run again", 'or st.get("mode") not in ("dry", "on")', ''),
 ("runs without its list", 'if lists is None:\n        return {"refused"', 'if False:\n        return {"refused"'),
 ("a ticker is planned without the list", 'if lists is None:\n        return out, {"failed": 1}', 'if lists is None:\n        lists = {"tickers": {}, "hold": {}}'),
 ("owed without its list", 'if job == "basis" and second_source() is None:', 'if False:'),
 ("a long weekly series is cut in parts", 'size = max(BATCH, len(rows)) if tf in TFS else BATCH', 'size = BATCH'),
 ("an unread ticker is passed over", '                    elif i < walk:\n                        todo.append(sym)', '                    elif i < walk:\n                        del unread[sym]'),
 ("the unread are asked tonight only", 'todo += sorted(unread) ', 'pass '),
 ("a silent ticker keeps the pass open", 'if unread[sym] >= UNREAD_TRIES:', 'if False:'),
 ("a vendor that is down is asked all night", 'if fails >= UNREAD_IN_A_ROW:', 'if False:'),
 ("an answer does not end the row", 'fails = 0 if got.get("vendor_calls") else fails', 'pass'),
 ("done with tickers unread", 'if ended == "done" and not unread:', 'if ended == "done":'),
 ("the second look moves the cursor", 'if i < walk:\n                    st.update(', 'if True:\n                    st.update('),
 ("a skipped job says nothing", '                _log.warning("[%s] (%s) not run before the build of %s: %s", TAGS[job], mode(job), night, why)\n', ''),
 ("the gate is not asked", 'why = skip_reason(now or datetime.now(_ET))', 'why = None'),
 ("a skipped job runs", 'night, why)\n                continue', 'night, why)'),
 ("a job that is off says so too", 'if mode(job) == "off":\n                continue\n            night', 'night'),
 ("the hours are not named", 'if 4 * 60 <= d.hour * 60 + d.minute < 20 * 60 or not fill._quiet_hours(now):', 'if False:'),
 ("the settle is not named", 'if bls._settle_due(now):', 'if False:'),
 ("nothing owed is not named", 'if why is None and not _owed(job, night):', 'if False:'),
 ("the unreadable list is not named", 'if why is None and job == "basis" and second_source() is None:', 'if False:'),
 ("dry writes", 'if how == "on":\n                                w, r, m', 'if True:\n                                w, r, m'),
]

def one(x):
    name, a, b = x
    s = S
    if a is not None:
        if s.count(a) != 1: return f"BADMUT | {name} | found {s.count(a)} times"
        s = s.replace(a, b)
    d = pathlib.Path(tempfile.mkdtemp()); (d / "mutant.py").write_text(s, encoding="utf-8"); (d / "mutplug.py").write_text(PLUG)
    env = {**os.environ, "MUT_SRC": str(d / "mutant.py"), "MUT_ROOT": str(ROOT), "PYTHONPATH": f"{d}{os.pathsep}{ROOT}", "PYTHONDONTWRITEBYTECODE": "1"}
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "mutplug", "-p", "no:cacheprovider", TESTS], cwd=ROOT, env=env, capture_output=True, text=True, timeout=600)
    fails = re.findall(r"^FAILED \S+::(\S+)", r.stdout, re.M); tail = (r.stdout.strip().splitlines() or [r.stderr[-300:]])[-1]
    ok = (not fails and r.returncode == 0) if a is None else bool(fails)
    return f"{'ok   ' if ok else 'ALIVE'} | {name} | {tail} | {', '.join(fails[:3])}"
def test_breakit():
    with cf.ThreadPoolExecutor(4) as ex: rows = list(ex.map(one, M))
    out = ROOT / "remote-out"; out.mkdir(exist_ok=True); (out / f"breakit-{MOD}.txt").write_text("\n".join(rows))
    bad = [r for r in rows if not r.startswith("ok ")]
    assert not bad, "BREAKIT %d of %d caught; " % (len(rows) - len(bad), len(rows)) + " ## ".join(bad)[:1500]
