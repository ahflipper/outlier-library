import pytest
from domain import Capture, Settings, parse, canonical, score, qualifies, DAY
from store import Store
from extract import Fixture, eligible

A = "ABCDEFGHIJK"
B = "BBCDEFGHIJK"
C = "CBCDEFGHIJK"


class Clock:
    now = 1800000000

    def __call__(self):
        return self.now

    def step(self, seconds=15):
        self.now += seconds


@pytest.fixture
def db(tmp_path):
    s = Store(tmp_path, Fixture(), Clock())
    yield s
    s.db.close()


def add(db, *ids):
    with db.tx():
        return db.capture(Capture(urls=[canonical(key) for key in ids]))


@pytest.mark.parametrize('url', ['https://youtu.be/'+A+'?si=123', canonical(A)+'&list=X', 'm.youtube.com/watch?t=1&v='+A])
def test_parse(url):
    assert parse(url) == A
    assert canonical(parse(url)) == 'https://www.youtube.com/watch?v='+A


@pytest.mark.parametrize('url', ['file://youtu.be/'+A, 'youtube.com.example/watch?v='+A, 'youtu.be/'+A+'/', 'https://youtu.be@evil/'+A, canonical(A)+'&v='+B, 'youtu.be/abc', 'youtu.be/'+A+'%20', 'https://[::'])
def test_bad_url(url):
    assert parse(url) is None


def test_capture(db):
    assert add(db, A, A) == dict(added=1, duplicates=1, invalid=[])
    assert db.library()[0]['status'] == 'pending'
    assert db.tick()
    v = db.library()[0]
    assert v['title'] == 'Video '+A and v['sample'] == 20
    assert v['raw'] == v['peak'] == v['snapshots'][0]['raw'] == 4.65
    assert v['url'] == canonical(A) and v['smart'] is None
    assert add(db, A)['duplicates'] == 1


def test_capture_error(db):
    key = 'FAIL1234567'
    add(db, key)
    db.tick()
    assert db.video(key)['status'] == 'error' and db.video(key)['error']


def test_baseline():
    rows = [dict(id=A, eligible=True, views=99999), dict(id=B, eligible=False, views=1),
            dict(id=C, eligible=True, views=None)]
    rows += [dict(id=str(i), eligible=True, views=v) for i,v in enumerate([1,2,3,4,10,100])]
    rows.insert(4, rows[3])
    result = score(A, 20, rows, Settings(samples=5))
    assert result == dict(raw=20/3, median=3, mean=4, sample=5, confidence='high')
    assert score(A, None, rows, Settings())['raw'] is None
    assert score(A, 0, rows, Settings())['raw'] is None
    assert score(A, 1, [], Settings())['median'] is None
    assert score(A, 1, [dict(id=B, eligible=True, views=0)], Settings())['raw'] is None


@pytest.mark.parametrize('fields', [dict(is_short=True),dict(url='/shorts/123'),dict(live_status='is_upcoming'),
                                     dict(was_live=True),dict(availability='private'),dict(is_live=True)])
def test_exclusions(fields):
    assert eligible(dict(fields, title='X', duration=600), True) is False
    assert eligible(dict(title='X', duration=600), False) is None
    assert eligible(dict(title='X', duration=60), True) is True



import shutil
import sqlite3
from fastapi.testclient import TestClient
from serve import application
from extract import Restricted, Transient, ExtractionError, normalize, Youtube, classify
from domain import smart_score, Refresh, Edit, Discovery
from store import MIGRATIONS


def client(db):
    return TestClient(application(db), base_url='http://127.0.0.1:8765',
                      headers={'Authorization':'Bearer '+db.token})


def test_http(db):
    c = client(db)
    path = '/api/capture'
    body = {'urls':[canonical(A), 'https://youtu.be/'+A, 'bad'], 'source':'extension'}
    assert c.get('/api/token').status_code == 403
    assert c.get('/api/token',headers={'Sec-Fetch-Site':'same-origin'}).json()['token'] == db.token
    assert c.get('/api/state',headers={'authorization':'Bearer nope'}).status_code == 403
    for key, value in [('host','remote.test'), ('origin','https://evil.test'), ('origin','null')]:
        assert c.post(path, json=body,headers={key:value}).status_code == 403
    ext = 'chrome-extension://'+'a'*32
    assert c.get('/api/token',headers={'origin':ext,'sec-fetch-site':'same-origin'}).status_code == 403
    response = c.options(path,headers={'Origin':ext,'Access-Control-Request-Method':'POST',
                                       'Access-Control-Request-Headers':'Authorization,Content-Type'})
    assert response.headers['access-control-allow-origin'] == ext
    assert c.post(path,content='bad').status_code == 415
    assert c.post(path,content='{',headers={'Content-Type':'application/json'}).status_code == 422
    assert c.post(path,json={'urls':[]}).status_code == 422
    assert c.post('/api/video',json={'id':'../../','notes':'x'}).status_code == 422
    assert c.post(path,json=body,headers={'Origin':ext}).json() == dict(added=1, duplicates=1, invalid=['bad'])
    assert c.get('/api/state').json()['videos'][0]['status'] == 'pending'
    assert db.tick()
    assert c.get('/api/state').json()['videos'][0]['source'] == 'extension'
    assert c.post('/api/video',json=dict(id=A,used=True,archived=True,notes="<script>")).is_success
    assert db.video(A)['notes'] == '<script>' and db.video(A)['used'] and db.video(A)['archived']
    assert c.post('/api/video',json=dict(id=A, archived=False)).is_success
    assert not db.video(A)['archived'] and db.video(A)['used']
    assert c.post('/api/refresh',json=dict(ids=[A],force=False)).json()['skipped'] == 1
    assert c.post('/api/queue',json=dict(action='pause')).json()['paused']
    assert not c.post('/api/queue',json=dict(action='resume')).json()['paused']


def test_shutdown(db):
    c = client(db)
    assert c.post('/api/shutdown',json={}).status_code == 409
    calls = []
    c.app.state.shutdown = lambda: calls.append(1)
    ext = 'chrome-extension://'+'a'*32
    assert c.post('/api/shutdown',json={},headers={'Origin':ext}).status_code == 403
    assert c.post('/api/shutdown',json={},headers={'authorization':'Bearer nope'}).status_code == 403
    assert c.post('/api/shutdown',json={},headers={'Origin':'https://evil.test'}).status_code == 403
    assert c.post('/api/shutdown',content='{}').status_code == 415
    assert not calls
    assert c.post('/api/shutdown',json={},headers={'Origin':'http://127.0.0.1:8765'}).json() == dict(stopping=True)
    assert calls == [1]


@pytest.mark.parametrize('override',[dict(minimum=4),dict(samples=6,minimum=7),dict(interval=9),dict(ttl=0),
                                     dict(days=-1),dict(rounds=101),dict(multiplier=0),dict(extractions=501),
                                     dict(candidates=0),dict(retries=5),dict(min_views=True),dict(unknown=2)])
def test_settings(db, override):
    assert client(db).post('/api/settings',json=override).status_code == 422
    assert db.settings == Settings()


def advance(db, secs=15):
    db.clock.step(secs)
    assert db.tick()


def test_refresh(db):
    add(db,A,B,C)
    assert db.tick()
    assert not db.tick()
    db.clock.step(2.9)
    assert not db.tick()  # imports wait 3-4 s between videos
    advance(db,1.1)
    advance(db,4)
    db.edit(Edit(id=C,archived=True))
    assert db.refresh(Refresh())['skipped'] == 2
    assert db.refresh(Refresh(ids=[B,B,C],force=True))['queued'] == 2
    with pytest.raises(ValueError):
        db.refresh(Refresh(force=True))
    db.control('pause')
    db.clock.step(100)
    assert not db.tick()
    db.control('resume')
    assert db.tick()
    assert db.queue()['completed'] == 1
    assert db.control('cancel')['skipped'] == 1
    assert not db.tick()
    db.clock.step(DAY)
    assert not db.tick()  # no scheduler
    assert db.refresh(Refresh())['queued'] == 2
    assert db.tick()
    advance(db)
    assert {v['id']:len(v['snapshots']) for v in db.library()} == {A:2,B:3,C:1}
    assert db.refresh(Refresh(ids=[B],force=True))['queued'] == 1
    advance(db)
    assert db.queue()['completed'] == 1


def test_recent_boundary_and_cache(db, monkeypatch):
    calls = []
    original = db.extractor.uploads
    monkeypatch.setattr(db.extractor,'uploads',lambda cid, now: calls.append(now) or original(cid,now))
    add(db,A)
    db.tick()
    db.clock.step(DAY-1)
    assert db.refresh(Refresh())['skipped'] == 1
    db.baseline(db.video(A)['channel_id'],24)
    assert len(calls) == 1
    db.clock.step(1)
    assert db.refresh(Refresh())['queued'] == 1
    db.tick()
    assert len(calls) == 2


def test_peak_and_failure(db, monkeypatch):
    add(db,A)
    db.tick()
    initial = db.video(A)
    original = db.extractor.details
    monkeypatch.setattr(db.extractor,'details',lambda k,t:dict(original(k,t),views=1000))
    db.refresh(Refresh(force=True))
    advance(db)
    good = db.video(A)
    assert good['raw'] == .1 and good['peak'] == initial['peak']
    def fail(*args):
        raise ExtractionError('Missing')
    monkeypatch.setattr(db.extractor,'details',fail)
    db.refresh(Refresh(force=True))
    advance(db)
    assert db.video(A) == dict(good, status='error',error='Missing')
    assert db.queue()['failed'] == 1 and len(db.library()[0]['snapshots']) == 2
    monkeypatch.setattr(db.extractor,'details',original)
    assert client(db).post('/api/retry',json={'id':A}).is_success
    advance(db)
    assert len(db.library()[0]['snapshots']) == 3 and db.video(A)['status'] == 'ready'


def test_retry(db,monkeypatch):
    def transient(*args):
        raise Transient('Network')
    monkeypatch.setattr(db.extractor,'details',transient)
    add(db,A)
    db.tick()
    for delay in [60,120]:
        db.clock.step(delay-1)
        assert not db.tick()
        advance(db,1)
    assert db.video(A)['status'] == 'error'
    db.clock.step(DAY)
    assert not db.tick()
    add(db,'FAIL1234567','FAIL1234568')
    db.set('settings',dict(retries=0))
    db.tick()
    advance(db)
    assert db.queue()['paused']


def test_no_block_retry(db, monkeypatch):
    def denied(*args):
        raise Restricted()
    monkeypatch.setattr(db.extractor,'details',denied)
    add(db,A,B)
    db.tick()
    assert db.queue()['paused'] and db.video(A)['status'] == 'error'
    db.clock.step(DAY)
    assert not db.tick() and db.video(B)['status'] == 'pending'
    assert not db.one('SELECT 1 FROM jobs WHERE id=?',A)
    for message in ['429 Too many requests','Sign in to confirm','CAPTCHA','HTTP Error 403']:
        assert classify(message) == 'restricted'


def test_persistence_and_migration(tmp_path):
    path = tmp_path/'library.db'
    conn = sqlite3.connect(path)
    conn.executescript(MIGRATIONS[0]+"PRAGMA user_version=1;")
    conn.execute("INSERT INTO meta VALUES('old','123')")
    conn.commit()
    conn.close()
    db = Store(tmp_path, Fixture(), Clock())
    assert db.get('old') == 123 and db.one('PRAGMA user_version') == len(MIGRATIONS)
    add(db,A,B)
    db.tick()
    advance(db)
    db.refresh(Refresh(force=True))
    db.clock.step()
    assert db.claim()['kind'] == 'refresh'
    db.db.close()
    reopened = Store(tmp_path,Fixture(),db.clock)
    assert reopened.token == db.token and reopened.queue()['queued'] == 2
    reopened.clock.step(DAY)
    assert reopened.queue()['paused'] and not reopened.tick()
    reopened.control('resume')
    assert reopened.tick()
    advance(reopened)
    reopened.db.close()
    last = Store(tmp_path,Fixture(),db.clock)
    last.clock.step(3*DAY)
    assert not last.tick() and len(last.library()) == 2 and last.queue()['completed'] == 2
    last.db.close()


def test_guidelines(db):
    c = client(db)
    made = c.post('/api/guideline', json=dict(name='Titles', text='Keep it short.')).json()
    assert made['id'] and made['name'] == 'Titles' and made['created'] == made['updated']
    db.clock.step(5)
    saved = c.post('/api/guideline', json=dict(id=made['id'], name='Titles v2', text='Shorter.')).json()
    assert saved['created'] == made['created'] and saved['updated'] > made['updated']
    other = c.post('/api/guideline', json=dict(name='Hooks')).json()
    state = c.get('/api/state').json()['guidelines']
    assert [g['name'] for g in state] == ['Hooks', 'Titles v2'] and state[1]['text'] == 'Shorter.'
    assert c.post('/api/guideline/delete', json=dict(id=other['id'])).status_code == 200
    assert [g['id'] for g in c.get('/api/state').json()['guidelines']] == [made['id']]
    assert c.post('/api/guideline', json=dict(id=other['id'], name='Gone')).status_code == 400
    assert c.post('/api/guideline', json=dict(name='x', extra=1)).status_code == 422
    locked = c.post('/api/guideline', json=dict(id=made['id'], name='Titles v2', text='Shorter.', locked=True)).json()
    assert locked['locked']
    assert c.post('/api/guideline', json=dict(id=made['id'], name='Titles v2', text='Changed', locked=True)).status_code == 400
    assert c.post('/api/guideline/delete', json=dict(id=made['id'])).status_code == 400
    unlocked = c.post('/api/guideline', json=dict(id=made['id'], name='Titles v2', text='Shorter.', locked=False)).json()
    assert not unlocked['locked'] and c.post('/api/guideline/delete', json=dict(id=made['id'])).status_code == 200


def test_guideline_copy(db, monkeypatch):
    import share
    sent = []
    monkeypatch.setattr(share, 'copy_file', lambda path, *_: sent.append(path))
    c = client(db)
    assert c.post('/api/guideline/copy', json=dict(name='Title.md', text='# Rules\n- **Short**')).status_code == 200
    assert sent[-1].name == 'Title.md' and sent[-1].read_text(encoding='utf-8') == '# Rules\n- **Short**'
    assert c.post('/api/guideline/copy', json=dict(name='Ideation prompt.md', text='Ideas')).status_code == 200
    assert sorted(p.name for p in db.outbox.glob('*.md')) == ['Ideation prompt.md']  # only the latest is kept
    for bad in ['../x.md', 'a/b.md', 'notes.txt', '.md']:
        assert c.post('/api/guideline/copy', json=dict(name=bad, text='x')).status_code == 422


def test_delete(db):
    from extract import thumbnail_path
    add(db,A,B,C)
    db.tick()
    advance(db,4)
    thumbnail_path(db.thumbs, A).write_bytes(b'jpg')
    db.refresh(Refresh(ids=[A,B],force=True))
    c = client(db)
    assert c.post('/api/delete', json=dict(ids=[A,C,A])).json() == {'deleted': 2}
    assert [v['id'] for v in db.library()] == [B]
    assert not db.one("SELECT 1 FROM snapshots WHERE id=?", A) and not db.one("SELECT 1 FROM jobs WHERE id IN (?,?)", A, C)
    assert not thumbnail_path(db.thumbs, A).exists() and db.queue()['skipped'] == 1
    assert c.post('/api/delete', json=dict(ids=[A])).json() == {'deleted': 0}
    assert c.post('/api/delete', json=dict(ids=[])).status_code == 422
    assert c.post('/api/delete', json=dict(ids=['bad'])).status_code == 422
    assert add(db,A)['added'] == 1  # pasting the link adds it back


def test_backup(db,tmp_path):
    add(db,A)
    db.tick()
    for i in range(10):
        path = db.backup()
        db.clock.step(DAY)
    assert len(list(path.parent.glob('*.db'))) == 7
    dest = tmp_path/'restore'
    dest.mkdir()
    shutil.copyfile(path,dest/'library.db')
    restored = Store(dest, Fixture(), db.clock)
    assert restored.library() == db.library() and restored.one('PRAGMA integrity_check') == 'ok'
    restored.db.close()


def test_pace_and_fairness(db):
    ids = [f'S{i:010d}' for i in range(20)]
    add(db,*ids)
    for key in ids:
        advance(db)
    assert db.refresh(Refresh(force=True))['queued'] == 20
    assert db.get('pace') == 60
    advance(db)
    add(db,A,B,C,'DDDDDDDDDDD')
    db.clock.step(59)
    assert not db.tick()
    advance(db,1)
    assert db.video(A)['status'] == 'ready'
    for i in range(3):
        advance(db,60)
    assert db.queue()['completed'] == 2  # after three captures, oldest refresh gets a turn



def test_age_and_thresholds():
    now = Clock()()
    video = dict(published=now-90*DAY, sample=5, views=20000, raw=2, eligible=True)
    assert qualifies(video, now, Settings())
    for change in [dict(published=now-90*DAY-1),dict(published=None),dict(published=now+1),
                   dict(views=19999),dict(raw=1.99999),dict(sample=4),dict(eligible=None),dict(raw=None)]:
        assert not qualifies(dict(video,**change),now,Settings())
    assert qualifies(video,now+400*DAY,Settings(days=0))


def test_age_matching():
    now = Clock()()
    v = dict(id=A,views=50000,published=now-10*DAY)
    peers = [(str(i),now-20*DAY,now-10*DAY,10000) for i in range(5)]
    extra = [(A,v['published'],now,123),('stale',now-999*DAY,now,999999),('1',now-20*DAY,now-9*DAY,500)]
    assert smart_score(v,peers[:-1]+extra,now,Settings()) is None
    assert smart_score(v,peers+extra,now,Settings()) == 5


def test_discovery(db):
    c = client(db)
    def post(action,**params):
        response = c.post('/api/discovery',json=dict(action=action,**params))
        assert response.is_success, response.text
        return response.json()
    sid = post('start')['id']
    assert c.post('/api/discovery',json={'action':'start'}).status_code == 400
    assert c.post('/api/settings',json=dict(multiplier=500)).is_success
    assert c.get('/api/discovery').json()['settings']['multiplier'] == 2
    params = dict(id=sid,round=1,items=[dict(id=A),dict(id=B,views=1),dict(id=A),
                                      dict(id=C,days=91),dict(id='FAIL1234567',views=None,days=None)])
    first = post('collect',**params)
    assert first['encountered'] == 4 and first['shortlisted'] == 2 and first['skipped'] == 2
    assert post('collect',**params) == first
    post('pause',id=sid)
    assert not db.tick()
    post('resume',id=sid)
    db.tick()
    advance(db)
    assert db.video(A)['fresh'] and not db.video(B)
    end = post('stop',id=sid)
    assert end['saved'] == 1 and end['failed'] == 1 and end['analysed'] == 2
    assert c.post('/api/video',json=dict(id=A,reject=True)).is_success
    assert not db.video(A)
    sid = post('start')['id']
    next_session = post('collect',id=sid,round=1,items=[dict(id=A),dict(id=B)])
    assert next_session['skipped'] == 1
    advance(db)
    assert not db.library() and db.session(sid)['saved'] == 0
    add(db,A)
    advance(db)
    assert db.video(A)['source'] == 'manual'


def test_discovery_review(db):
    c = client(db)
    sid = c.post('/api/discovery', json=dict(action='start')).json()['id']
    c.post('/api/discovery', json=dict(action='collect', id=sid, round=1, items=[dict(id=A), dict(id=B), dict(id=C)]))
    db.tick(); advance(db); advance(db)
    found = [v['id'] for v in db.library() if v.get('review')]
    assert sorted(found) == sorted([A, B, C]) and all(db.video(k)['fresh'] for k in found)
    db.refresh(Refresh())  # refresh all leaves videos waiting for review alone
    assert not db.one("SELECT 1 FROM jobs WHERE kind='refresh'")
    assert c.post('/api/review', json=dict(ids=[A, B], action='add')).json() == {'count': 2}
    assert not db.video(A)['review'] and not db.video(B)['review'] and db.video(A)['source'] == 'discovery'
    assert c.post('/api/review', json=dict(ids=[A, C], action='dismiss')).json() == {'count': 1}  # A was already added
    assert db.video(A) and not db.video(C) and db.one("SELECT 1 FROM rejected WHERE id=?", C)
    assert c.post('/api/review', json=dict(ids=[A], action='keep')).status_code == 422
    add(db, 'DDDDDDDDDDD')
    assert db.video('DDDDDDDDDDD').get('review') is None  # pasted links skip review


def test_discovery_budgets_and_stop(db):
    db.set('settings',dict(rounds=2,candidates=3,extractions=1))
    sid = db.discovery(Discovery(action='start'))['id']
    state = db.discovery(Discovery(action='collect',id=sid,round=1,items=[{'id':A},{'id':B}]))
    assert state['status'] == 'complete' and state['shortlisted'] == 1
    db.discovery(Discovery(action='stop',id=sid))
    assert not db.tick()
    db.set('settings',dict(candidates=1))
    sid = db.discovery(Discovery(action='start'))['id']
    state = db.discovery(Discovery(action='collect',id=sid,round=1,items=[dict(id=A,views=1),dict(id=B)]))
    assert state['status'] == 'complete' and state['encountered'] == 1 and not db.tick()


def test_discovery_finish_keeps_analyses(db):
    sid = db.discovery(Discovery(action='start'))['id']
    db.discovery(Discovery(action='collect', id=sid, round=1, items=[{'id':A}, {'id':B}]))
    assert db.discovery(Discovery(action='finish', id=sid))['status'] == 'complete'
    assert db.one("SELECT count(*) FROM jobs WHERE kind='discovery'") == 2  # unlike stop, nothing is dropped
    db.tick()
    db.clock.step(2.9)
    assert not db.tick()  # discoveries are analysed 3-4 s apart
    advance(db, 1.1)
    assert db.session(sid)['analysed'] == 2


def test_session_restart_and_manual_priority(db):
    with db.tx():
        sid = db.discovery(Discovery(action='start'))['id']
        db.discovery(Discovery(action='collect',id=sid,round=1,items=[{'id':A}]))
    db.db.close()
    reopened = Store(db.root, Fixture(), db.clock)
    assert reopened.session(sid)['status'] == 'paused' and not reopened.tick()
    add(reopened,A)
    assert reopened.tick() and reopened.video(A)['source'] == 'manual'
    assert reopened.session(sid)['skipped'] == 1
    assert not reopened.tick()
    reopened.db.close()


def test_youtube_adapter(monkeypatch):
    import yt_dlp
    from extract import child
    cid = 'UC'+'A'*22
    def mock(self,url, download, process, ie_key):
        assert download is False and self.params['skip_download'] and self.params['proxy'] == ''
        if process:
            assert ie_key == 'YoutubeTab' and url == 'https://www.youtube.com/channel/'+cid+'/videos'
            return dict(entries=[dict(id=A, title='A',duration=60, view_count=1),
                                 dict(id=B, title='B',duration=60,url='/shorts/'+B)])
        assert url == canonical(A) and ie_key == 'Youtube'
        return dict(id=A,title='<script>',duration=610,live_status='not_live',channel_id=cid,
                    formats=[dict(width=1280,height=720)],
                    upload_date='20250101',view_count=20000,channel_url='https://evil.test')
    monkeypatch.setattr(yt_dlp.YoutubeDL,'extract_info',mock)
    d = child('details',A)
    assert d['eligible'] and d['published'] == 1735689600 and d['views'] == 20000
    assert d['channel_url'].endswith(cid)
    assert [r['eligible'] for r in child('uploads',cid)] == [True,False]
    with pytest.raises(ValueError):
        child('uploads','../../invalid')
    with pytest.raises(ValueError):
        child('details','http://remote.test')



def test_format_evidence():
    ambiguous = dict(title="Video", live_status="not_live",duration=610)
    assert eligible(ambiguous,False) is None
    assert eligible(dict(ambiguous,width=480,height=720),False) is None
    assert eligible(dict(ambiguous,is_shorts=True,width=1280,height=720),False) is False
    assert eligible(ambiguous, True) is True


def test_thumbnails(db,monkeypatch):
    import extract
    calls = []
    class LocalResponse:
        def open(self,url,timeout):
            calls.append(url)
            return self

        def __enter__(self):
            return self

        def __exit__(self,*args):
            pass

        def read(self,size):
            assert size <= 1500001
            return b'\xff\xd8\xffjpeg'
    monkeypatch.setattr(extract,'build_opener',lambda *handlers:LocalResponse())
    for key in [A,A,A.lower()]:
        assert Youtube().thumbnail(key,db.thumbs)
    assert len(calls) == 2 and calls[0] == 'https://i.ytimg.com/vi/'+A+'/hqdefault.jpg'
    assert client(db).get('/thumb/'+A).content == b'\xff\xd8\xffjpeg'
    with pytest.raises(ValueError):
        Youtube().thumbnail('../evil',db.thumbs)


def test_timeout_and_restrictions(monkeypatch):
    import subprocess
    def timeout(cmd, **opts):
        assert opts['timeout'] == 55 and 'shell' not in opts
        raise subprocess.TimeoutExpired(cmd,55)
    monkeypatch.setattr(subprocess,'run',timeout)
    with pytest.raises(Transient):
        Youtube().details(A,0)
    monkeypatch.setattr(subprocess,'run',lambda *args,**kw:subprocess.CompletedProcess([],0,b'{"error":"restricted"}'))
    with pytest.raises(Restricted):
        Youtube().uploads('UC'+'A'*22,0)

