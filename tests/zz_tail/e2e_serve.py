"""e2e_serve.py <port> <workers>: the server's own main, with the factory above."""
import e2e_clock  # noqa: F401
import logging
import sys
import uvicorn
if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    uvicorn.run("e2e_factory:build", factory=True, workers=int(sys.argv[2]), host="127.0.0.1", port=int(sys.argv[1]),
                log_level="info", timeout_graceful_shutdown=2, access_log=False, timeout_worker_healthcheck=60)
