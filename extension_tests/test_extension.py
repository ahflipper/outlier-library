"""Headless only. No traffic to YouTube or an existing browser profile."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

import pytest
from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
EXT = HERE.parent / "extension"
HOME = "https://www.youtube.com/"
WATCH = HOME + "watch?v=AbCdEfghI_0"
EXPECTED = [
    {"id": "AbCdEfghI_0", "days": 14, "views": 45000},
    {"id": "AbCdEfghI_1", "days": 0, "views": 1200000},
    {"id": "AbCdEfghI_2", "days": None, "views": None},
]


@pytest.fixture(scope="module")
def browser():
    with TemporaryDirectory(dir=HERE) as profile, sync_playwright() as playwright:
        # OUTLIER_TEST_BROWSER runs these checks in an installed Chromium-based browser instead of Playwright's own.
        browser_path = os.environ.get("OUTLIER_TEST_BROWSER")
        ctx = playwright.chromium.launch_persistent_context(
            profile, **({"executable_path": browser_path} if browser_path else {"channel": "chromium"}), headless=True,
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--disable-background-networking"])

        def offline(route):
            url = route.request.url
            if url in (HOME, WATCH):
                route.fulfill(path=HERE / "home.html", content_type="text/html")
            elif url.startswith(("chrome-extension://", "http://127.0.0.1:8765/")):
                route.continue_()
            else:
                route.abort()

        ctx.route("**/*", offline)
        try:
            yield ctx
        finally:
            ctx.close()


def test_visible_homepage_parser(browser):
    # Evaluate the exact self-contained script injected by the production worker.
    script = (EXT / "discovery.mjs").read_text(encoding="utf-8")
    fn = "function collectVisible" + script.split("export function collectVisible", 1)[1].split("export function controller", 1)[0]
    page = browser.new_page()
    page.goto(HOME)
    assert page.evaluate(fn, 500) == EXPECTED
    assert page.evaluate(fn, 1) == EXPECTED[:1]
    # Auto-scan counts every loaded card, including ones scrolled past, but never hidden ones.
    loaded = page.evaluate("([fn]) => (0, eval)('(' + fn + ')')(500, true)", [fn])
    assert loaded == EXPECTED + [{"id": "AbCdEfghI_A", "views": None, "days": None}]
    page.goto(WATCH)
    assert page.evaluate(fn, 500) is None
    page.close()


@pytest.fixture
def local_api():
    captures = []

    class MockLibrary(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, data):
            self.send_response(200 if self.headers.get("Authorization") == "Bearer fixture" else 401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

        def do_GET(self):
            assert self.path == "/api/discovery"
            self.reply({"sessions": [], "settings": {"rounds": 6}, "queue": {"paused": False}})

        def do_POST(self):
            assert self.path == "/api/capture"
            captures.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.reply({"added": int(len(captures) == 1), "duplicates": int(len(captures) > 1)})

    with ThreadingHTTPServer(("127.0.0.1", 8765), MockLibrary) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield captures
        finally:
            server.shutdown()
            thread.join()


def test_unpacked_extension(browser, local_api):
    worker = (browser.service_workers or [browser.wait_for_event("serviceworker", timeout=10000)])[0]
    assert worker.url.startswith("chrome-extension://") and worker.url.endswith("/worker.js")
    worker.evaluate("() => chrome.storage.local.clear()")
    popup_url = worker.url.removesuffix("worker.js") + "popup.html"
    errors = []
    popup = browser.new_page()
    popup.on("pageerror", lambda exc: errors.append(str(exc)))
    # Mock activeTab grants, which require a real toolbar gesture. Manifest,
    # popup, worker messaging, storage and local network requests are genuine.
    tab_id = worker.evaluate("async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].id")
    tab = {"id": tab_id, "active": True, "url": WATCH + "&t=12"}
    popup.add_init_script("if(location.protocol==='chrome-extension:') chrome.tabs.query = async () => ["
                          + json.dumps(tab) + "];")
    worker.evaluate("tab => {chrome.tabs.get = async id => id === tab.id ? tab : null}", tab)
    popup.goto(popup_url)
    expect(popup.locator("#pairing")).to_have_attribute("open", "")
    popup.locator("#token").fill("wrong")
    popup.locator("#pair").click()
    expect(popup.locator("#feedback")).to_contain_text("Pair again")
    popup.locator("#token").fill("fixture")
    popup.locator("#pair").click()
    expect(popup.locator("#connection")).to_have_text("Connected")
    popup.locator("#save").click()
    expect(popup.locator("#feedback")).to_have_text("Saved to library")
    popup.reload()
    expect(popup.locator("#connection")).to_have_text("Connected")
    popup.locator("#save").click()
    expect(popup.locator("#feedback")).to_have_text("Already in library")
    assert local_api == [{"urls": [WATCH], "source": "extension"}] * 2
    assert not errors
    popup.close()




@pytest.fixture
def library():
    # Real HTTP, auth, SQLite, queue and FastAPI. No production data directory.
    import socket
    import time
    import uvicorn
    from serve import Store, Fixture, application

    with TemporaryDirectory(dir=HERE) as directory, socket.socket() as sock:
        sock.bind(("127.0.0.1", 8765))
        db = Store(Path(directory), Fixture(), fixture=True)
        server = uvicorn.Server(uvicorn.Config(application(db, 8765, True), log_level="error"))
        thread = Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(.05)
            assert server.started
            yield db
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            assert not thread.is_alive()


def test_unpacked_to_real_fixture(browser, library):
    worker = (browser.service_workers or [browser.wait_for_event("serviceworker", timeout=10000)])[0]
    worker.evaluate("() => chrome.storage.local.clear()")
    popup_url = worker.url.removesuffix("worker.js") + "popup.html"
    errors = []

    def create_popup(url):
        popup = browser.new_page()
        popup.on("pageerror", lambda exc: errors.append(str(exc)))
        tab_id = worker.evaluate("async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].id")
        tab = {"id": tab_id, "active": True, "url": url, "incognito":True}
        popup.add_init_script("if(location.protocol==='chrome-extension:') chrome.tabs.query = async () => ["
                              + json.dumps(tab) + "];")
        worker.evaluate("""({tab,cards}) => {
            chrome.tabs.get = async id => id === tab.id ? tab : null;
            chrome.scripting.executeScript = async ({target, args}) =>
                target.tabId === tab.id ? [{result:cards.slice(0,args[0])}] : [];
        }""", {"tab": tab, "cards": EXPECTED})
        popup.goto(popup_url)
        return popup

    save = create_popup(WATCH)
    save.locator("#token").fill(library.token)
    save.locator("#pair").click()
    expect(save.locator("#connection")).to_have_text("Connected")
    save.locator("#save").click()
    expect(save.locator("#feedback")).to_have_text("Saved to library")
    save.close()

    home = create_popup(HOME)
    expect(home.locator("#connection")).to_have_text("Connected")
    home.locator("#start").click()
    expect(home.locator("#progress")).to_contain_text("· scanning")
    expect(home.locator("#counts dd")).to_have_count(6)
    # Auto-scan scrolls and collects the next round by itself, with no further clicks.
    expect(home.locator("#progress")).to_contain_text("2 / 20 · scanning", timeout=15000)
    home.locator("#pause").click()
    expect(home.locator("#progress")).to_contain_text("paused")
    home.reload()
    expect(home.locator("#progress")).to_contain_text("paused")
    expect(home.locator("#feedback")).to_have_text("")  # pausing is not an error
    home.locator("#resume").click()
    expect(home.locator("#progress")).to_contain_text("scanning")
    expect(home.locator("#progress")).to_contain_text("3 / 20 · scanning", timeout=15000)
    expect(home.locator("#counts dd").nth(3)).to_have_text("2", timeout=10000)
    home.locator("#stop").click()
    expect(home.locator("#progress")).to_contain_text("stopped")
    with library.tx():
        session = library.sessions()[0]
        assert session["encountered"] == 3 and session["skipped"] == 1
        assert session["shortlisted"] == session["analysed"] == session["saved"] == 2
        assert {v["id"]:(v["source"], v.get("review")) for v in library.library()} == {
            "AbCdEfghI_0":("extension", None), "AbCdEfghI_1":("discovery", True), "AbCdEfghI_2":("discovery", True)
        }  # found videos wait for review instead of joining the library
    assert not errors
    home.close()
