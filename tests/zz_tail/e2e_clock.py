"""The wall clock of this process, moved by E2E_OFFSET seconds (a session at any hour). Import before anything else."""
import datetime as _dt
import os
import time

OFF = float(os.environ.get("E2E_OFFSET", "0"))
_time, _time_ns, _D, _d = time.time, time.time_ns, _dt.datetime, _dt.date
if OFF:
    import pandas  # noqa: F401 - first: its C parts crash on a datetime class that is not the real one
    time.time = lambda: _time() + OFF
    time.time_ns = lambda: _time_ns() + int(OFF * 1e9)

    class _M(type(_D)):
        def __instancecheck__(cls, x):
            return isinstance(x, _D)

        def __subclasscheck__(cls, c):
            return issubclass(c, _D)

    class datetime(_D, metaclass=_M):
        @classmethod
        def now(cls, tz=None):
            return _D.fromtimestamp(_time() + OFF, tz)

        @classmethod
        def utcnow(cls):
            return _D.fromtimestamp(_time() + OFF, _dt.timezone.utc).replace(tzinfo=None)

        @classmethod
        def today(cls):
            return _D.fromtimestamp(_time() + OFF)

    class _Md(type(_d)):
        def __instancecheck__(cls, x):
            return isinstance(x, _d)

        def __subclasscheck__(cls, c):
            return issubclass(c, _d)

    class date(_d, metaclass=_Md):
        @classmethod
        def today(cls):
            return _D.fromtimestamp(_time() + OFF).date()
    _dt.datetime, _dt.date = datetime, date
