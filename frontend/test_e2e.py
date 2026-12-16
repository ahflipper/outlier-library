"""Playwright against the production client, FastAPI, sqlite and deterministic metadata fixtures."""
import platform
import time

from playwright.sync_api import expect


def button(page, text):
    return page.get_by_role("button", name=text, exact=True)


def post(page, path, data):
    return page.evaluate("""async ([endpoint, body]) => {
      const {token} = await (await fetch('/api/token')).json()
      const response = await fetch('/api/'+endpoint, {
        method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+token},
        body:JSON.stringify(body)})
      if(!response.ok) throw Error(await response.text())
      return response.json()
    }""", [path, data])


def layout(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.evaluate("""Array.from(document.querySelectorAll('article')).every(el =>
        el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1)""")


def test_library(page, server):
    server.start()
    page.goto(server.url)
    expect(page.get_by_text("Your library is empty")).to_be_visible()
    links = page.get_by_label("YouTube URLs")
    links.fill("https://youtu.be/A0123456789?si=abc\nhttps://youtube.com/watch?v=A0123456789\n"
               "https://youtu.be/Z0123456789\nhttps://youtu.be/FAIL1234567")
    start = time.perf_counter()
    links.press("Enter")
    articles = page.locator("article")
    expect(articles).to_have_count(3, timeout=2000)
    print("bulk submit to 3 cards (ms)", round((time.perf_counter()-start)*1000))
    expect(page.get_by_text("3 added · 1 duplicates")).to_be_visible()
    expect(page.get_by_text("Fixture unavailable. Retry this video.")).to_be_visible()
    button(page, "Retry").click()
    expect(page.get_by_text("Video FAIL1234567")).to_be_visible()
    expect(articles).to_have_count(3)
    page.get_by_label("Sort by").select_option("views")
    expect(articles.first).to_contain_text("Video Z0123456789")
    button(page, "Sort ascending").click()
    expect(articles.first).to_contain_text("Video A0123456789")
    button(page, "Filters").click()
    page.get_by_label("Source", exact=True).select_option("manual")
    page.get_by_label("Min multiplier").fill("4.66")
    page.get_by_label("Max views").fill("48000")
    page.get_by_label("From", exact=True).fill("2000-01-01")
    page.get_by_role("searchbox").fill("studio f")
    expect(articles).to_have_count(1)
    expect(articles.first).to_contain_text("Video FAIL1234567")
    page.get_by_role("searchbox").fill("Studio A")
    expect(page.get_by_text("No matching videos")).to_be_visible()
    page.locator(".filters").get_by_text("Clear filters").click()
    expect(articles).to_have_count(3)

    card = button(page, "Details for Video A0123456789")
    card.press("Enter")
    dialog = page.get_by_role("dialog")
    expect(dialog.get_by_text("4.65×", exact=True).first).to_be_visible()
    expect(dialog.get_by_role("link", name="Open original")).to_have_attribute(
        "href","https://www.youtube.com/watch?v=A0123456789")
    dialog.get_by_label("Notes").fill("<b>Editing idea</b>")
    button(dialog, "Save notes").click()
    expect(button(dialog, "Save notes")).to_be_disabled()
    button(dialog, "Mark used").click()
    expect(button(dialog, "Mark unused")).to_be_visible()
    button(dialog, "Archive").click()
    expect(articles).to_have_count(2)
    button(page, "Archive").click()
    expect(articles).to_have_count(1)
    card.click()
    expect(dialog.get_by_label("Notes")).to_have_value("<b>Editing idea</b>")
    button(dialog, "Restore").click()
    expect(page.get_by_text("Your archive is empty")).to_be_visible()
    button(page, "Library").click()
    expect(articles).to_have_count(3)

    page.get_by_label("Select Video A0123456789").check()
    button(page,"Refresh selected (1)").click()
    expect(page.locator(".refresh")).to_contain_text("1 skipped")
    card.click()
    dialog.get_by_label("Include refreshed within 24h").check()
    button(dialog, "Refresh video").click()
    expect(page.locator(".refresh")).to_contain_text("1 completed")
    card.click()
    expect(dialog.get_by_text("Snapshot history (2)")).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).not_to_be_visible()
    button(page, "Random outlier").click()
    expect(dialog).to_be_visible()
    page.keyboard.press("Escape")
    button(page, "Settings").click()
    page.get_by_label("Minimum multiplier").fill("3.5")
    button(page, "Save settings").click()
    expect(page.get_by_text("Settings saved")).to_be_visible()
    server.stop()
    expect(page.get_by_text("Disconnected", exact=True)).to_be_visible()
    server.start()
    expect(page.get_by_text("Connected", exact=True)).to_be_visible()
    page.reload()
    expect(page.get_by_label("Minimum multiplier")).to_have_value("3.5")  # a refresh keeps the open tab
    button(page, "Library").click()
    expect(articles).to_have_count(3)
    expect(page.get_by_label("Sort by")).to_have_value("views")
    card.click()
    expect(dialog.get_by_label("Notes")).to_have_value("<b>Editing idea</b>")
    expect(button(dialog,"Mark unused")).to_be_visible()
    page.keyboard.press("Escape")
    button(page, "Settings").click()
    expect(page.get_by_label("Minimum multiplier")).to_have_value("3.5")
    layout(page)


def test_discovery(page, server):
    server.start()
    page.goto(server.url)
    button(page,"Discovery").click()
    expect(page.get_by_text("No discovery sessions yet.")).to_be_visible()
    sid = post(page,"discovery",{"action":"start"})["id"]
    button(page,"Pause").click()
    expect(page.get_by_role("cell",name="paused")).to_be_visible()
    button(page,"Resume").click()
    expect(page.get_by_role("cell",name="active")).to_be_visible()
    post(page,"discovery",dict(action="collect",id=sid,round=1,items=[dict(id="D0123456789",views=50000,days=10)]))
    expect(page.locator("tbody td").nth(6)).to_have_text("1")
    # Found outliers wait for review instead of joining the library.
    review = page.locator(".review article")
    expect(review).to_contain_text("Video D0123456789")
    expect(page.locator("nav .badge")).to_have_text("1")
    button(page,"Stop").click()
    expect(page.get_by_role("cell",name="stopped")).to_be_visible()
    button(page,"Library").click()
    expect(page.get_by_text("Your library is empty")).to_be_visible()
    button(page,"Discovery").click()
    button(review,"Add").click()
    expect(page.get_by_text("Nothing to review yet.")).to_be_visible()
    expect(page.locator("nav .badge")).to_have_count(0)
    button(page,"Library").click()
    button(page,"Filters").click()
    page.get_by_label("New discoveries").check()
    expect(page.locator("article")).to_contain_text("Video D0123456789")
    button(page,"Details for Video D0123456789").click()
    button(page,"Reject").click()
    button(page,"Permanently reject").click()
    expect(page.get_by_text("Your library is empty")).to_be_visible()


def test_large_library(page, browser, server):
    server.start(1000)
    print("Environment",platform.platform(),platform.python_version(),browser.version)
    for width in (800,1280,1920):
        page.set_viewport_size(dict(width=width,height=900))
        start=time.perf_counter()
        page.goto(server.url)
        articles = page.locator("article")
        expect(articles).to_have_count(48)
        expect(page.get_by_role("heading",name="Library 1000")).to_be_visible()
        elapsed = round((time.perf_counter()-start)*1000)
        layout(page)
        search = page.get_by_role("searchbox")
        start=time.perf_counter()
        search.fill("S0000000999")
        expect(articles).to_have_count(1)
        expect(articles).to_contain_text("Video S0000000999")
        print(width,"navigation to 48 cards (ms)",elapsed,"filter to final ID (ms)",round((time.perf_counter()-start)*1000))
        search.clear()
        button(page,"Filters").click()
        layout(page)
        page.get_by_label("Page number").select_option("21")
        expect(articles).to_have_count(40)
        button(page,"Settings").click()
        expect(page.get_by_text("Extension pairing")).to_be_visible()
        layout(page)

    button(page,"Library").click()
    post(page,"queue",{"action":"pause"})
    expect(page.get_by_text("Queue paused by user.")).to_be_visible()
    page.get_by_label("Select page").check()
    page.get_by_label("Include refreshed within 24h").check()
    button(page,"Refresh selected (48)").click()
    expect(page.locator(".refresh")).to_contain_text("48 queued")
    button(page,"Resume queue").click()
    button(page,"Pause queue").click()
    expect(page.get_by_text("Queue paused by user.")).to_be_visible()
    button(page,"Cancel refresh").click()
    expect(page.locator(".refresh")).to_contain_text("0 queued")
    button(page,"Resume queue").click()
    button(page,"Refresh all").click()
    expect(page.locator(".refresh")).to_contain_text("1000 skipped")



def test_close_server(page, server):
    server.start()
    page.goto(server.url)
    expect(page.get_by_text("Connected", exact=True)).to_be_visible()
    # Record the tab-close request instead of letting the browser act on it; end with null so
    # Playwright does not call the function the assignment evaluates to.
    page.evaluate("window.closeCalls = 0; window.close = () => { window.closeCalls++ }; null")
    button(page, "Close server").click()
    assert server.process.wait(timeout=15) == 0
    expect(page.get_by_text("Outlier Library is closed")).to_be_visible()
    assert page.evaluate("window.closeCalls") == 1
    page.wait_for_timeout(2500)
    expect(page.get_by_text("Disconnected")).to_have_count(0)
