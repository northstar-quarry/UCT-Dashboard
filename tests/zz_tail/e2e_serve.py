"""e2e_serve.py <port> <workers>: several processes of the real server on one listening socket, as its supervisor starts them.
Its own small supervisor: it says how a process ended. One process: e2e_serve.py <port> <workers> <socket number>."""
import e2e_clock  # noqa: F401
import faulthandler
import logging
import os
import signal
import socket
import subprocess
import sys
import time


def one(fd):
    faulthandler.enable()
    import uvicorn
    logging.basicConfig(level=logging.INFO)
    uvicorn.Server(uvicorn.Config("e2e_factory:build", factory=True, log_level="info", timeout_graceful_shutdown=2,
                                  access_log=False)).run(sockets=[socket.socket(fileno=fd)])


def several(port, n):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", port)); s.listen(2048); s.set_inheritable(True)
    ps = [subprocess.Popen([sys.executable, os.path.abspath(__file__), str(port), str(n), str(s.fileno())], pass_fds=[s.fileno()]) for _ in range(n)]
    stop = []
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *a: stop.append(1))
    told = set()
    while not stop:
        for p in ps:
            if p.poll() is not None and p.pid not in told:
                told.add(p.pid); print("process", p.pid, "ENDED with", p.returncode, flush=True)
        time.sleep(0.2)
    for p in ps: p.terminate()
    for p in ps:
        try: p.wait(10)
        except subprocess.TimeoutExpired: p.kill()


if __name__ == "__main__":
    one(int(sys.argv[3])) if len(sys.argv) > 3 else several(int(sys.argv[1]), int(sys.argv[2]))
