"""Isolated browser tests of the production client with controlled network states."""

from pathlib import Path
from urllib.parse import urlparse


from playwright.sync_api import expect


DIST = Path(__file__).resolve().parent / "dist"
ORIGIN = "http://127.0.0.1:8765"


def mock_state(page, video=None, hold=False):
    state = dict(videos=[video] if video else [], settings={}, sessions=[],
                 queue=dict(paused=False, queued=0, running=0, completed=0, failed=0, skipped=0, eta=0, reason=""))
    flags = {"offline": False}
    capture = []
    pending = []

    def handle(route):
        path = urlparse(route.request.url).path
        if path == "/api/token":
            return route.fulfill(json={"token": "mock"})
        if path.startswith("/api/"):
            assert route.request.headers.get("authorization") == "Bearer mock"
            if flags["offline"]:
                return route.abort()
            if path == "/api/state":
                if hold and not pending:
                    pending.append(route)
                    return
                return route.fulfill(json=state)
            if path == "/api/capture":
                capture.append(route.request.post_data_json)
                state["videos"] = [dict(id="TestID12345", status="pending", source="manual", snapshots=[], added=1, archived=False, fresh=False, used=False, notes='')]
                return route.fulfill(json=dict(added=1, duplicates=0, invalid=[]))
            return route.fulfill(status=400, json={"detail": "Fixture error"})
        if path.startswith("/thumb/"):
            return route.fulfill(status=404)
        return route.fulfill(path=DIST / (path.lstrip("/") or "index.html"))

    page.route(ORIGIN + "/**", handle)
    page.goto(ORIGIN)
    if hold:
        expect(page.get_by_text("Loading library…")).to_be_visible()
        page.wait_for_timeout(50)
        pending[0].fulfill(json=state)
    return state, capture, flags


def test_capture_pending_error(page):
    state, capture, _ = mock_state(page)
    expect(page.get_by_text("Your library is empty")).to_be_visible()
    url = "https://youtu.be/TestID12345"
    links = page.get_by_label("YouTube URLs")
    links.fill(url)
    links.press("Enter")
    expect(page.get_by_text("Pending", exact=True)).to_be_visible()
    assert capture == [{"urls": [url], "source": "manual"}]
    state["videos"][0].update(status="error", error="Metadata unavailable")
    expect(page.get_by_text("Metadata unavailable")).to_be_visible()
    page.get_by_role("button", name="Retry", exact=True).click()
    expect(page.get_by_text("Fixture error")).to_be_visible()





def test_loading_untrusted_and_missing(page):
    video = dict(id="TestID12345", status="ready", source="manual", snapshots=[], added=1,
                 archived=False, fresh=False, used=False, notes="", duration=None, raw=None,
                 views=None, median=None, channel="Y"*500, thumbnail="/thumb/TestID12345",
                 title="Title <svg onload=alert(1)>"+"X"*1000)
    state, _, _ = mock_state(page, video=video, hold=True)
    card = page.locator("article")
    expect(card.locator(".title")).to_have_text(video["title"])
    expect(card.locator(".title svg")).to_have_count(0)
    expect(card.locator(".muted")).to_have_text(["— views · Date unknown", "— median · — avg"])
    expect(card.get_by_label("No thumbnail")).to_be_visible()
    state["videos"][0].update(raw=1000000.12, views=9000000000000, median=88888888, duration=88888)
    expect(card.locator(".cover b")).to_have_text("1M×")
    for width in (800,1280,1920):
        page.set_viewport_size({"width":width,"height":750})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert card.evaluate("el=>el.scrollWidth<=el.clientWidth")
        card.locator(".card").press("Enter")
        dialog = page.get_by_role("dialog")
        expect(dialog).to_be_visible()
        assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth")
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
