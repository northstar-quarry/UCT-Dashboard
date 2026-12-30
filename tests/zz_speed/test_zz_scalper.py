"""Throw-away: how long the lock is held when a member who trades one symbol all day has many trades replaced at once."""
import cProfile, io, os, pathlib, pstats, random, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from zz_helper import Broker, at, auth_db, broker, day, empty_file, on, order, record, run  # noqa: F401
from api.services.journal_two.broker import hand_over

ODD = os.environ.get('ZZ_ODD') == '1'
DAYS, A_DAY = int(os.environ.get('ZZ_DAYS', 40)), int(os.environ.get('ZZ_ROUNDS', 25))


def test_a_scalper(broker, monkeypatch, capfd):
    rnd, records, price = random.Random(5), [], 180.0
    for d in range(DAYS, 0, -1):
        held = 0
        for n in range(A_DAY):
            price += rnd.uniform(-.4, .4); size = rnd.randint(1, 900) if ODD else rnd.choice((100, 200, 300, 50, 150)); held += size
            records.append(record(f'b{d}-{n}', 'BUY', size, round(price, 2), day(d), stock='TSLA'))
        n = 0
        while held:
            size = min(held, rnd.randint(1, 900) if ODD else rnd.choice((100, 200, 250, 75, 125))); held -= size; n += 1
            records.append(record(f's{d}-{n}', 'SELL', size, round(price + rnd.uniform(-1, 1.2), 2), day(d), stock='TSLA'))
    real, held, prof = hand_over._in_one, [], cProfile.Profile()
    look = os.environ.get('ZZ_PROFILE') == '1'

    def timed(conn, user_id, work):
        def inner(c):
            t = time.perf_counter(); look and prof.enable()
            try: return work(c)
            finally: look and prof.disable(); held.append(round(time.perf_counter() - t, 2))
        return real(conn, user_id, inner)
    monkeypatch.setattr(hand_over, '_in_one', timed)
    said = []

    def go(what, work):
        held.clear(); t = time.perf_counter(); work(); said.append(f'{what:50} {time.perf_counter() - t:6.2f} s, under the lock {held}, {len(broker.shares())} trades')
    go('first', lambda: broker.syncs(*records, full=True))
    old = record('older', 'BUY', 60, 150.0, day(DAYS + 5), stock='TSLA')
    records.insert(0, old); broker.history = list(records)
    go('an older purchase appears: all pairs change', lambda: broker.syncs(full=True))
    out = io.StringIO(); look and pstats.Stats(prof, stream=out).sort_stats('cumulative').print_stats(30); prof2 = out.getvalue()
    if hasattr(broker, 'links_again'):
        again = broker.links_again(); go('linked again: every trade under another name', lambda: broker.syncs(*again, full=True))
    with capfd.disabled():
        print('\n' + '\n'.join(said)); print('\n'.join(l[:150] for l in prof2.splitlines()))
    o = pathlib.Path(__file__).resolve().parents[2] / 'remote-out'; o.mkdir(exist_ok=True); (o / 'scalper.txt').write_text('\n'.join(said), encoding='utf8')
