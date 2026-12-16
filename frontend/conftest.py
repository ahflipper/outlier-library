"""Private browser and disposable server for the Outlier test suite."""
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

os.environ["PLAYWRIGHT_BROWSERS_PATH"] = "0"
ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as driver:
        # OUTLIER_TEST_BROWSER runs the suite in an installed Chromium-based browser instead of Playwright's own.
        path = os.environ.get("OUTLIER_TEST_BROWSER")
        chromium = driver.chromium.launch(headless=True, **({"executable_path": path} if path else {}))
        yield chromium
        chromium.close()


@pytest.fixture
def page(browser):
    page = browser.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    yield page
    page.close()
    assert not errors


class Server:
    process = None

    def __init__(self, path):
        self.path = path
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"

    def start(self, seed=0):
        self.process = subprocess.Popen(
            [sys.executable, "serve.py", "--port", str(self.port), "--fixture", self.path, "--seed", str(seed)],
            cwd=ROOT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            assert self.process.poll() is None, "fixture server exited"
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.05)
        raise TimeoutError("fixture server unavailable")

    def stop(self):
        if self.process and self.process.poll() is None:
            if os.name == "nt":
                # The venv python.exe is a launcher with the real interpreter as its child; end both, or the
                # child can still hold library.db open when the temporary folder is deleted.
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(self.process.pid)], capture_output=True)
            else:
                self.process.terminate()
            self.process.wait(timeout=10)


@pytest.fixture
def server():
    with tempfile.TemporaryDirectory(dir=ROOT/"frontend") as path:
        server = Server(path)
        try:
            yield server
        finally:
            server.stop()

