# deliberately broken copies of "a read sees the tail it derived itself", in this checkout, one after another (scratch: never merged)
import os, subprocess, sys, time
R = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")) + "/"; PY = sys.executable
S, F, L, M = 'api/services/bars_sqlite.py', 'api/services/bars_fetch.py', 'api/services/bars_api_roles.py', 'api/bars_api_main.py'
C = [
# ── the tail in the store's readers
('the outer block is not restored', S, "        _laid.tails, _laid.as_of = before\n", "        _laid.tails = _laid.as_of = None\n"),
('a block that raises leaves its tail behind', S, "    try:\n        yield tails\n    finally:\n        _laid.tails, _laid.as_of = before\n", "    yield tails\n    _laid.tails, _laid.as_of = before\n"),
('every thread sees the tail', S, "_laid = threading.local()\n", "_laid = type('Shared', (), {})()\n"),
('the name as written', S, "    return tails.get((ticker.upper(), str(tf))) if tails else None\n", "    return tails.get((ticker, str(tf))) if tails else None\n"),
('a dropped tail stays in the header', S, "    if _laid.tails:\n        _laid.tails.clear()\n", ""),
('dropped, but the block stays open', S, "        _laid.as_of.clear()\n    _laid.tails = None\n", "        _laid.as_of.clear()\n"),
# ── the label: how new the rows are
('the label of a tail given up stays', S, "    if getattr(_laid, \"as_of\", None):\n        _laid.as_of.clear()\n", ""),
('an inner block sees the outer label', S, "    _laid.tails, _laid.as_of = tails, {}\n", "    _laid.tails, _laid.as_of = tails, before[1] or {}\n"),
('a label outside a block', S, "    if getattr(_laid, \"as_of\", None) is not None:\n        _laid.as_of[", "    if getattr(_laid, \"as_of\", None) is None: _laid.as_of = {}\n    if True:\n        _laid.as_of["),
('the label under the name as written', S, "        _laid.as_of[(ticker.upper(), str(tf))] =", "        _laid.as_of[(ticker, str(tf))] ="),
('no number means none', S, "newest_rev(ticker, (tf,)) if rev is None else int(rev)", "0 if rev is None else int(rev)"),
('the oldest number', S, "    return max(int(r or 0) for r in _series_revs(", "    return min(int(r or 0) for r in _series_revs("),
('the contract does not ask for the label', 'api/services/bar_contract.py', 'max(int(meta.get("rev") or 0), _bs.read_as_of(tkr, src))', 'int(meta.get("rev") or 0)'),
('the label of the asked timeframe, not of the series read', 'api/services/bar_contract.py', "_bs.read_as_of(tkr, src))", "_bs.read_as_of(tkr, tf))"),
('the label replaces a newer one', 'api/services/bar_contract.py', 'max(int(meta.get("rev") or 0), _bs.read_as_of(tkr, src))', '_bs.read_as_of(tkr, src) or int(meta.get("rev") or 0)'),
('the label without the 5m', F, "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf))", "newest_rev(ticker_up, (_DERIVED_BASE_TF, tf))"),
('the label without the 15m', F, "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf))", "newest_rev(ticker_up, (_LIVE_BASE_TF, tf))"),
('the label without the asked series', F, "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf))", "newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF))"),
('the label read after the rows', F, "        _sqlite.rows_as_of(ticker_up, tf, as_of)\n", "        _sqlite.rows_as_of(ticker_up, tf, _sqlite.newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf)))\n"),
('no label for a laid tail', F, "    if laid:\n        _sqlite.rows_as_of(ticker_up, tf, as_of)\n", ""),
('no label after a waited write', F, "    _sqlite.rows_as_of(ticker_up, tf)      # bars-api: labelled as the store is after that write, whatever came of it\n", ""),
('after a waited write the 5m counts too', F, "    _sqlite.rows_as_of(ticker_up, tf)      # bars-api: labelled as the store is after that write, whatever came of it\n", "    _sqlite.rows_as_of(ticker_up, tf, _sqlite.newest_rev(ticker_up, ('5', '15', tf)))\n"),
('the stored row wins', S, "    end = {r[0]: r for r in rows[cut:]}\n    end.update((r[0], r) for r in tail)\n", "    end = {r[0]: r for r in tail}\n    end.update((r[0], r) for r in rows[cut:])\n"),
('the oldest instead of the newest', S, "out[max(0, len(out) - newest):]", "out[:newest]"),
('one too many', S, "out[max(0, len(out) - newest):]", "out[max(0, len(out) - newest - 1):]"),
('a negative limit is a limit', S, "    return out if newest is None or newest < 0 else", "    return out if newest is None else"),
('unsorted', S, "*(end[k] for k in sorted(end))]", "*end.values()]"),
('stored rows between the tail rows are lost', S, "    end = {r[0]: r for r in rows[cut:]}\n", "    end = {}\n"),
('the row at the tail first key twice', S, "    while cut and rows[cut - 1][0] >= tail[0][0]:\n", "    while cut and rows[cut - 1][0] > tail[0][0]:\n"),
('another writer is not asked', S, '    if os.environ.get("ONE_WRITER_YIELD", "0").strip() == "1":\n        return None\n', ''),
('a refused bar is laid', S, "    if refused or moved or len(kept) != len(bars):\n", "    if moved:\n"),
('a moved bar is laid', S, "    if refused or moved or len(kept) != len(bars):\n", "    if refused:\n"),
('held history is laid', S, "    if _history_keys(c, tf, rows):\n        return None\n", ""),
('more digits than a price has', S, "    kept, refused = _writable_bars(ticker, tf, _grained(bars))\n    kept, moved = _grid_rows(ticker, tf, kept, False)\n    if refused", "    kept, refused = _writable_bars(ticker, tf, bars)\n    kept, moved = _grid_rows(ticker, tf, kept, False)\n    if refused"),
('restated rows are laid', S, "    rows = _without_restatements(c, ticker, tf, sorted((ticker, tf, int(b[\"t\"]), *_row_values(b)) for b in kept))\n", "    rows = sorted((ticker, tf, int(b[\"t\"]), *_row_values(b)) for b in kept)\n"),
('whole numbers stay whole', S, "*(None if x is None else float(x) for x in r[3:7])", "*r[3:7]"),
('the last time is the stored one', S, "    return max(last or 0, tail[-1][0]) if tail else last\n", "    return last\n"),
('the last time is the tail alone', S, "    return max(last or 0, tail[-1][0]) if tail else last\n", "    return tail[-1][0] if tail else last\n"),
('get_bars without the tail', S, "    return _under(tail, rows, max_bars) if tail else rows\n\n\ndef _stored_bars", "    return rows\n\n\ndef _stored_bars"),
('the night is drawn', S, "    return _under([r for r in tail if not 3600 <= r[0] % 86400 < 28800], rows, max_bars) if tail else rows\n", "    return _under(tail, rows, max_bars) if tail else rows\n"),
('no tail without the night', S, "    return _under([r for r in tail if not 3600 <= r[0] % 86400 < 28800], rows, max_bars) if tail else rows\n", "    return rows\n"),
('replay sees the future', S, "    return _under([r for r in tail if r[0] <= int(to_key)], rows, max_bars) if tail else rows\n", "    return _under(tail, rows, max_bars) if tail else rows\n"),
('since= gives what the client has', S, "    return _under([r for r in tail if r[0] > since_ts], rows) if tail else rows\n", "    return _under(tail, rows) if tail else rows\n"),
('since= without the tail', S, "    return _under([r for r in tail if r[0] > since_ts], rows) if tail else rows\n", "    return rows\n"),
# ── the derivation
('30m / 60m from the stored 15m', F, "    for step, step_last in {_DERIVED_BASE_TF: int(last15), tf: int(last)}.items():\n", "    for step, step_last in {tf: int(last)}.items():\n"),
('what only the write can say is skipped', F, "        if rows is None:\n            return None                   #", "        if rows is None:\n            continue                      #"),
('nothing stored in the 15m', F, "    if not last15:\n        return None\n    as_of =", "    last15 = last15 or last\n    as_of ="),
('an older closed candle above a changed 15m', F, "        if _derived_bucket_start(tf, min(laid[_DERIVED_BASE_TF])) < b0:\n            return None\n", ""),
('... judged by the newest changed 15m', F, "_derived_bucket_start(tf, min(laid[_DERIVED_BASE_TF])) < b0", "_derived_bucket_start(tf, max(laid[_DERIVED_BASE_TF])) < b0"),
('a closed tail with more shares is left alone', F, "                return None\n    if laid:\n", "                pass\n    if laid:\n"),
('... also while it is forming', F, "        if b0 not in laid.get(tf, ()) and _bucket_end(tf, b0, int(tf) * 60) <= _time.time():\n", "        if b0 not in laid.get(tf, ()):\n"),
('... also when it was rebuilt', F, "        if b0 not in laid.get(tf, ()) and _bucket_end(tf, b0, int(tf) * 60) <= _time.time():\n", "        if _bucket_end(tf, b0, int(tf) * 60) <= _time.time():\n"),
('laid, but nobody is told', F, "    return bool(laid)\n", "    return False\n"),
# ── the write behind
('a follower asks nobody to write', F, '        _roles.send_kick("derive", ticker_up, tf)\n        return\n', '        return\n'),
('the leader waits for its write', F, "lambda: _local_tail_repair(ticker_up, tf, last), 0.0,\n                 sem=_TAIL_WRITE_SEM)", "lambda: _local_tail_repair(ticker_up, tf, last), 0.15,\n                 sem=_TAIL_WRITE_SEM)"),
('any number of writes at once', F, "lambda: _local_tail_repair(ticker_up, tf, last), 0.0,\n                 sem=_TAIL_WRITE_SEM)", "lambda: _local_tail_repair(ticker_up, tf, last), 0.0)"),
('a kick without the proof', F, "    if tf in _LIVE_DERIVED_TFS and _live_base_proof(t) is not None:\n        last = _sqlite.get_last_ts(t, tf)\n", "    if tf in _LIVE_DERIVED_TFS:\n        last = _sqlite.get_last_ts(t, tf)\n"),
('a kick for any timeframe', F, "    if tf in _LIVE_DERIVED_TFS and _live_base_proof(t) is not None:\n        last = _sqlite.get_last_ts(t, tf)\n", "    if _live_base_proof(t) is not None:\n        last = _sqlite.get_last_ts(t, tf)\n"),
('a kick for a name with nothing stored', F, "        if last:\n            _write_tail_behind(t, tf, int(last))\n", "        _write_tail_behind(t, tf, int(last or 0))\n"),
('no write is asked for', F, "        if own:\n            _write_tail_behind(ticker_up, tf, int(last))\n", ""),
('a write is asked for by every read', F, "        if own:\n            _write_tail_behind(ticker_up, tf, int(last))\n", "        _write_tail_behind(ticker_up, tf, int(last))\n"),
('an unreadable store is an error', F, "        except Exception:                  # noqa: BLE001 - unreadable: the write's way, below, decides\n            own = None\n", "        except ZeroDivisionError:\n            own = None\n"),
('the block stays open on the old way', F, "        if own is not None:\n            return own\n        _sqlite.no_own_tails()\n", "        if own is not None:\n            return own\n"),
# ── the read around it
('a repair of since= starts at the laid tail', F, "        if _own_tail:                     # (the 5m lost its proof meanwhile) a repair starts at the STORED tail\n", "        if False:\n"),
('answered from the memory cache', F, "    cached = None if _own_tail else cache.get(cache_key)\n", "    cached = cache.get(cache_key)\n"),
('kept in the memory cache', F, "    _cset = lambda k, v, ttl: _own_tail or cache.set(", "    _cset = lambda k, v, ttl: cache.set("),
('a repair starts at the laid tail', F, "    if _own_tail and (_fresh_needed or not _roles.is_follower()):\n", "    if False:\n"),
('a short answer goes to the leader', F, "    if _own_tail and (_fresh_needed or not _roles.is_follower()):\n", "    if _own_tail:\n"),
('the leader fetches depth from a laid tail', F, "    if _own_tail and (_fresh_needed or not _roles.is_follower()):\n", "    if _own_tail and _fresh_needed:\n"),
('a follower goes on with a laid tail', F, "    if _own_tail and (_fresh_needed or not _roles.is_follower()):\n", "    if _own_tail and not _roles.is_follower():\n"),
('derived after the memory cache', F, "    _own_first = _sqlite.own_tails_open()\n", "    _own_first = False\n"),
# ── roles: the kick, the reason, the look
('the leader does not know the kick', L, ', "derive": _kick_derive}', '}'),
('a follower may claim work', L, '        if _role == "follower":\n            leader_only("%s: %s"', '        if False:\n            leader_only("%s: %s"'),
('the reason has no job', L, 'leader_only("%s: %s" % (self._what, str(k).replace(":", "_").split("_")[0]))', 'leader_only(self._what)'),
('the look does not wait', L, "OWN_TAIL_LINE_S = 6.0, 45.0", "OWN_TAIL_LINE_S = 0.0, 45.0"),
('looked at again at once', L, "OWN_TAIL_LINE_S = 6.0, 45.0", "OWN_TAIL_LINE_S = 6.0, 5.0"),
('no end to what waits', L, "        if len(_own_looks) < OWN_TAIL_WAITING:\n", "        if True:\n"),
('what waits too long is not counted', L, '        elif looks:\n            counts["not looked at"] = len(looks)\n', ''),
('any number of looks a second', L, "due[:OWN_TAIL_LOOKS], due[OWN_TAIL_LOOKS:]", "due, []"),
('a second look is dropped', L, "+ [x for x in rest if x[4]]\n", "\n"),
('first looks go first', L, "key=lambda x: not x[4])", "key=lambda x: x[4])"),
('dropped looks are not counted', L, "    if dropped:\n", "    if False:\n"),
('looked at before its time', L, "due = sorted((x for x in _own_looks if x[0] <= now)", "due = sorted((x for x in _own_looks if True)"),
('counted at the first look', L, "            if not again:\n                continue\n", ""),
('the newest count as closed', L, "        if ends > answered - OWN_TAIL_SETTLED_S:\n", "        if ends > answered:\n"),
('the forming candle counts as closed', L, "        if ends > answered - OWN_TAIL_SETTLED_S:\n", "        if False:\n"),
('only the time is compared', L, "        same = held.get(int(r[0])) == tuple(r)\n", "        same = int(r[0]) in held\n"),
('missing is called different', L, 'k = "closed differ" if int(r[0]) in held else "closed missing"', 'k = "closed differ"'),
('no case is named', L, "    if again and off:\n", "    if False:\n"),
('all cases are named', L, "for r in off[:OWN_TAIL_CASES - len(cases)])", "for r in off)"),
('a swap of the store ends the look', L, "        except (LeaderOnly, Exception):   # noqa: BLE001 - a store being replaced, or unreadable now: no look\n", "        except ZeroDivisionError:\n"),
('read past the barrier', L, "    with follower_read_scope():\n        held = {int(r[0]): tuple(r)", "    if True:\n        held = {int(r[0]): tuple(r)"),
('nothing is looked at again', L, "        if off:\n            _own_note([(now + OWN_TAIL_AGAIN_S", "        if False:\n            _own_note([(now + OWN_TAIL_AGAIN_S"),
('the counts go on forever', L, "        t = dict(_own_tally)\n        _own_tally.clear()\n", "        t = dict(_own_tally)\n"),
('a difference is no warning', L, '(_log.warning if "cases" in t else _log.info)(line)', '_log.info(line)'),
('one failing turn ends it', L, "        except Exception as e:            # noqa: BLE001 - a look is never worth a thread\n", "        except ZeroDivisionError as e:\n"),
('the look has no switch', L, "    if OWN_TAIL_CHECK:\n        now = time.time()\n", "    if True:\n        now = time.time()\n"),
('the count has no switch', L, '    if OWN_TAIL_CHECK:\n        _own_note([], **{"to the leader: "', '    if True:\n        _own_note([], **{"to the leader: "'),
('no thread', L, "    if _own_thread is None:\n", "    if False:\n"),
('its switch is on whatever it says', L, 'OWN_TAIL_CHECK = os.environ.get("BARS_OWN_TAIL_CHECK", "1").strip() != "0"', 'OWN_TAIL_CHECK = True'),
# ── the route
('the switch does nothing', M, "    if not _READ_OWN_TAIL:\n        return serve()\n", ""),
('the switch is not read', M, '_READ_OWN_TAIL = os.environ.get("BARS_READ_OWN_TAIL", "1").strip() != "0"', '_READ_OWN_TAIL = True'),
('off unless set', M, '_READ_OWN_TAIL = os.environ.get("BARS_READ_OWN_TAIL", "1").strip() != "0"', '_READ_OWN_TAIL = os.environ.get("BARS_READ_OWN_TAIL", "").strip() == "1"'),
('no header', M, '        answer.headers["X-Bars-Tail"] = "own"\n', ''),
('no look', M, "        bars_api_roles.note_own_tail(laid)\n", ""),
('the header on every answer', M, "    if laid:\n        answer.headers", "    if True:\n        answer.headers"),
('the leader keeps the old way', M, "    if not bars_api_roles.is_follower():\n        return _with_own_tails(serve)\n", "    if not bars_api_roles.is_follower():\n        return serve()\n"),
('a follower keeps the old way', M, "        with bars_api_roles.follower_read_scope():\n            return _with_own_tails(serve)\n", "        with bars_api_roles.follower_read_scope():\n            return serve()\n"),
('a hand-over is not counted', M, "        bars_api_roles.note_handed_over(why)\n", ""),
('a hand-over does not say why', M, '    hdrs["X-Bars-Leader-For"] = why            # what this process could not do itself\n', ''),
('the start does not say the value', M, "BARS_READ_OWN_TAIL=%d (a 15m", "BARS_READ_OWN_TAIL (%d, a 15m"),
('the start mixes the two up', M, "role, _READ_OWN_TAIL,\n              bars_api_roles.OWN_TAIL_CHECK)", "role, bars_api_roles.OWN_TAIL_CHECK,\n              _READ_OWN_TAIL)"),
]
SAME = {'... also when it was rebuilt': 'a rebuilt candle is its own derivation: only one more look at it',
        'a follower goes on with a laid tail': 'every way on from there claims a job, and a follower that claims one hands over'}
def run(w, W, only=()):
    mine = [(n, *c) for n, c in enumerate(C) if c[0] not in SAME and (n in only if only else n % W == w)]; out = []
    src = {f: open(R + f, encoding='utf-8', newline='').read() for f in (S, F, L, M, 'api/services/bar_contract.py')}; bad = 0; t0 = time.time()
    os.makedirs(R + 'remote-out', exist_ok=True)
    def say(*a):
        out.append(' '.join(str(x) for x in a)); print(out[-1], flush=True)
        with open(R + f'remote-out/copies_{w}.txt', 'a', encoding='utf-8') as f: f.write(out[-1] + '\n')
    def tests():
        try:
            r = subprocess.run([PY, '-m', 'pytest', 'tests/test_bars_read_own_tail.py', '-q', '-x', '-p', 'no:cacheprovider'], cwd=R, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=240)
            return r.returncode, r.stdout
        except subprocess.TimeoutExpired: return 99, 'TIMED OUT'
    code, text = tests()
    if code: say('THE UNBROKEN FILES FAIL', text[-1500:]); return 1, out
    for n, says, f, a, b in mine:
        s = src[f]
        if s.count(a) != 1 or a == b: say('NO FIT    ', n, says, s.count(a)); bad += 1; continue
        open(R + f, 'w', encoding='utf-8', newline='').write(s.replace(a, b))
        try: code, text = tests()
        finally: open(R + f, 'w', encoding='utf-8', newline='').write(s)
        line = [l for l in text.splitlines() if l.startswith(('FAILED', 'ERROR'))][:1]; ok = code == 1; bad += not ok
        say('caught    ' if ok else 'NOT CAUGHT', n, says, '|', line[0].replace('FAILED tests/test_bars_read_own_tail.py::', '')[:110] if line else text[-150:].replace('\n', ' '))
    say('worker', w, len(mine), 'copies, not caught:', bad, round(time.time() - t0), 's; files as before:', all(open(R + f, encoding='utf-8', newline='').read() == src[f] for f in src))
    return bad, out


def go(w):
    bad, out = run(w, 4, [int(x) for x in os.environ.get('COPIES_ONLY', '').split(',') if x])
    assert not bad, '\n'.join(l for l in out if not l.startswith('caught'))
