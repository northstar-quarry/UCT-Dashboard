"""AUDIT-1 O2 (12-05): the fixture network guard decides by HOSTNAME at create_connection and admits the resolved
addresses of allow-listed names (the SDK dials the resolved IP through socket.connect). No real network: a mock
resolver and a recording raw connect, plus one real dial to a local listener."""
import socket
import threading

import pytest

from tools import agent_bench_data as abd


def test_the_control_passes():
    assert abd.net_guard_control() == {"allowed_name": "allowed", "other_name": "refused", "raw_ip": "refused"}


def _guard(allow, mapping, dialled, attempts):
    def resolve(host, port, *_a, **_k):
        ip = mapping.get(str(host).lower())
        if ip is None:
            raise socket.gaierror("unknown")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]
    return abd._net_guard(attempts, allow, _resolve=resolve, _raw_connect=lambda s, a: dialled.append(a))


def test_an_allow_listed_name_resolving_off_loopback_is_allowed_and_its_ip_granted():
    dialled, attempts = [], []
    undo = _guard(("api.example.test",), {"api.example.test": "198.51.100.20"}, dialled, attempts)
    try:
        socket.create_connection(("api.example.test", 443), 5).close()
        assert dialled == [("198.51.100.20", 443)]
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)          # the granted IP, dialled raw (a reconnect)
        s.connect(("198.51.100.20", 443))
        s.close()
        assert attempts == []
    finally:
        undo()


@pytest.mark.parametrize("target", [("other.example.test", 443), ("198.51.100.20", 443)])
def test_another_name_or_a_literal_ip_is_refused(target):
    dialled, attempts = [], []
    undo = _guard(("api.example.test",), {"api.example.test": "198.51.100.20", "other.example.test": "198.51.100.21"}, dialled, attempts)
    try:
        with pytest.raises(abd.NetworkRefused):
            socket.create_connection(target, 5)
        assert dialled == [] and attempts == [target[0]]
    finally:
        undo()


def test_a_raw_connect_to_an_ungranted_ip_is_refused():
    dialled, attempts = [], []
    undo = _guard(("api.example.test",), {"api.example.test": "198.51.100.20"}, dialled, attempts)
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        with pytest.raises(abd.NetworkRefused):
            s.connect(("203.0.113.5", 443))
        s.close()
    finally:
        undo()


def test_a_real_dial_through_the_guard_reaches_a_local_listener():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    port = srv.getsockname()[1]
    got = []
    th = threading.Thread(target=lambda: got.append(srv.accept()[0].recv(4)))
    th.start()
    attempts = []
    # the allow-listed NAME resolves (mock) to the listener; the guard dials it for real
    undo = abd._net_guard(attempts, ("listener.example.test",),
                          _resolve=lambda h, p, *a, **k: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", p))])
    try:
        c = socket.create_connection(("listener.example.test", port), 5)
        c.sendall(b"ping")
        c.close()
    finally:
        undo()
    th.join(5)
    srv.close()
    assert got == [b"ping"] and attempts == []
