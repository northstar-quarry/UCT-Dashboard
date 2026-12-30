"""Throw-away, never part of a pull request: how long a sync of a very active member takes, and how long another member's save waits for it."""
import os, pathlib, random, sqlite3, sys, threading, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from zz_helper import Broker, at, auth_db, broker, day, empty_file, on, order, record, run  # noqa: F401 (fixtures)

OUT = pathlib.Path(__file__).resolve().parents[2] / 'remote-out'


class Other(threading.Thread):
    """Another member who saves something all the time: every wait is written down."""
    def __init__(self):
        super().__init__(daemon=True); self.waits, self.stop, self.lost = [], False, 0
    def run(self):
        c = sqlite3.connect(auth_db._DB_PATH, timeout=60, isolation_level=None)
        while not self.stop:
            t = time.perf_counter()
            try: c.execute('BEGIN IMMEDIATE'); c.execute('INSERT INTO zz_other VALUES (1)'); c.execute('COMMIT')
            except sqlite3.OperationalError: self.lost += 1
            self.waits.append(time.perf_counter() - t); time.sleep(.004)
        c.close()


def test_how_long_it_takes(broker, monkeypatch):
    c = auth_db.get_connection(); c.execute('CREATE TABLE zz_other (x)'); c.commit(); c.close()
    rnd, records, said = random.Random(3), [], []
    names = ['NVDA', 'AMD', 'TSLA', 'META', 'AAPL', 'PLTR', 'COIN', 'SMCI', 'AVGO', 'MSFT']
    for n in range(5000):
        ago = 900 - n * 890 // 5000; s = rnd.choice(names); p = round(rnd.uniform(50, 400), 2)
        records += [record(f's{n}a', 'BUY', 10 + n % 90, p, at(ago, '10:%02d' % (n % 60)), stock=s), record(f's{n}b', 'SELL', 10 + n % 90, round(p * rnd.uniform(.95, 1.06), 2), at(ago, '14:%02d' % (n % 60)), stock=s)]
    for n in range(2500):
        ago = 900 - n * 890 // 2500; k = {'underlying_symbol': {'symbol': rnd.choice(names)}, 'strike_price': float(100 + n % 40 * 5), 'expiration_date': on(ago - 20), 'option_type': 'CALL'}
        records += [record(f'o{n}a', 'OPEN', 1 + n % 7, 2.5, at(ago, '10:%02d' % (n % 60)), k), record(f'o{n}b', 'CLOSE', 1 + n % 7, 3.1, at(ago, '15:%02d' % (n % 60)), k)]
    records.sort(key=lambda r: r['trade_date'])

    def timed(what, work):
        other = Other(); other.start(); time.sleep(.3); before = len(other.waits); given_up = 0
        while True:
            t = time.perf_counter()
            try: work(); took = time.perf_counter() - t; break
            except sqlite3.OperationalError as e:
                given_up += 1; why = str(e)
                if given_up == 12: other.stop = True; other.join(70); time.sleep(.2); t = time.perf_counter(); work(); took = time.perf_counter() - t; break
        time.sleep(.1); other.stop = True; other.join(70); waits = sorted(other.waits[before:]) or [0]
        said.append(f'{what:46} {took:6.2f} s; the other one waits {waits[-1] * 1000:6.0f} ms at most, {waits[len(waits) // 2] * 1000:5.1f} ms mostly, {other.lost} lost; given up {given_up} times' + (f' ({why})' if given_up else '')); print(said[-1], flush=True)

    timed('first sync, 5,000 share + 2,500 option trades', lambda: broker.syncs(*records, full=True))
    assert len(broker.shares()) == 5000 and len(broker.options()) == 2500
    timed('nothing new, all of it read again', lambda: broker.syncs(full=True))
    timed('nothing new, the usual night', lambda: broker.syncs())
    k = {'underlying_symbol': {'symbol': 'NVDA'}, 'strike_price': 555.0, 'expiration_date': on(-20), 'option_type': 'CALL'}
    fills = [order('f1', 'OPEN', 5, 2.0, at(1, '10:31'), k), order('f2', 'CLOSE', 5, 2.6, at(1, '11:31'), k), order('f3', 'BUY', 70, 100.0, at(1, '10:32'), stock='AMD'), order('f4', 'SELL', 70, 104.0, at(1, '12:32'), stock='AMD')]
    timed('a look with four new fills', lambda: broker.looks(*fills)); timed('a look with nothing new', lambda: broker.looks(*fills))
    broker_records = [record('r1', 'OPEN', 5, 2.0, at(1, '10:31'), k), record('r2', 'CLOSE', 5, 2.61, at(1, '11:31'), k), record('r3', 'BUY', 70, 100.0, at(1, '10:32'), stock='AMD'), record('r4', 'SELL', 70, 104.02, at(1, '12:32'), stock='AMD')]
    timed('the night their four records come', lambda: broker.syncs(*broker_records))
    assert len(broker.shares()) == 5001 and len(broker.options()) == 2501
    old, broker.history = broker.history, []
    if hasattr(broker, 'links_again') and os.environ.get('ZZ_LINK', '1') == '1':
        broker.history = old; old = broker.links_again()
        timed('linked again: every trade under another name', lambda: broker.syncs(*old, full=True))
        said.append(f'after it: {len(broker.shares())} share and {len(broker.options())} option trades in the account')
    OUT.mkdir(exist_ok=True); (OUT / 'speed.txt').write_text('\n'.join(said), encoding='utf8'); print('\n'.join(said))
