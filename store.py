"""One writer; network I/O always happens outside database transactions."""
import json
import random
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from domain import Settings, pending, parse, score, smart_score, qualifies
from extract import Restricted, ExtractionError, Transient, thumbnail_path, thumbnail_url
import share

MIGRATIONS = [
    """
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE videos(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
    CREATE TABLE snapshots(id TEXT, at REAL, views INTEGER, raw REAL, smart REAL);
    CREATE INDEX history ON snapshots(id,at);
    CREATE TABLE jobs(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, kind TEXT, session TEXT,
                      status TEXT DEFAULT 'queued', tries INTEGER DEFAULT 0, due REAL DEFAULT 0);
    CREATE TABLE channels(id TEXT PRIMARY KEY, at REAL, uploads TEXT);
    """,
    """
    CREATE TABLE sessions(id TEXT PRIMARY KEY, doc TEXT);
    CREATE TABLE seen(session TEXT, id TEXT, PRIMARY KEY(session,id));
    CREATE TABLE rejected(id TEXT PRIMARY KEY);
    """,
    """
    CREATE TABLE ideas(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
    """,
    """
    CREATE TABLE guidelines(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
    """
]


class Store:
    def __init__(self, root, extractor, clock=time.time, fixture=False):
        self.root = Path(root)
        self.thumbs = self.root/'thumbs'
        self.thumbs.mkdir(parents=True, exist_ok=True)
        self.shots = self.root/'shots'
        self.shots.mkdir(exist_ok=True)
        self.outbox = self.root/'outbox'
        # A fixture never reads the real Downloads folder.
        self.downloads = self.root/'downloads' if fixture else share.downloads_folder()
        self.lock = threading.RLock()
        self.clock = clock
        self.extractor = extractor
        self.fixture = fixture
        self.db = sqlite3.connect(self.root/'library.db', check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.sql = self.db.execute
        self.sql('PRAGMA journal_mode=WAL')
        version = self.sql('PRAGMA user_version').fetchone()[0]
        if version > len(MIGRATIONS):
            raise RuntimeError("Database is from a newer version")
        for i, migration in enumerate(MIGRATIONS[version:], version+1):
            self.db.executescript(f'BEGIN;{migration} PRAGMA user_version={i}; COMMIT;')
        with self.tx():
            self.token = self.get('token') or secrets.token_urlsafe(32)
            self.set('token', self.token)
            self.sql("UPDATE jobs SET status='queued' WHERE status='running'")
            if self.one("SELECT 1 FROM jobs WHERE kind='refresh'") and not self.get('paused'):
                self.set('paused', 'Interrupted refresh. Resume the queue when ready.')
            for s in self.sessions():
                if s['status'] == 'active':
                    s['status'] = 'paused'
                    self.save_session(s)

    @contextmanager
    def tx(self):
        with self.lock, self.db:
            yield

    def one(self, query, *params):
        row = self.sql(query, params).fetchone()
        return row[0] if row else None

    def get(self, key, default=None):
        value = self.one('SELECT value FROM meta WHERE key=?', key)
        return json.loads(value) if value else default

    def set(self, key, value):
        self.sql('INSERT OR REPLACE INTO meta VALUES(?,?)', (key, json.dumps(value)))

    @property
    def settings(self):
        return Settings(**self.get('settings', {}))

    def video(self, key):
        return json.loads(self.one('SELECT doc FROM videos WHERE id=?', key) or 'null')

    def save(self, video):
        self.sql('INSERT OR REPLACE INTO videos VALUES(?,?)', (video['id'], json.dumps(video)))

    def library(self):
        rows = {}
        for key, doc in self.sql('SELECT id,doc FROM videos ORDER BY rowid DESC'):
            rows[key] = dict(json.loads(doc), snapshots=[])
        for row in self.sql('SELECT * FROM snapshots ORDER BY at'):
            point = dict(row)
            key = point.pop('id')
            if key in rows:
                rows[key]['snapshots'].append(point)
        return list(rows.values())

    def sessions(self):
        return [json.loads(r[0]) for r in self.sql("SELECT doc FROM sessions ORDER BY rowid DESC")]

    def save_session(self, session):
        self.sql('INSERT INTO sessions VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc',
                 (session['id'], json.dumps(session)))

    def ideas(self):
        return [json.loads(r[0]) for r in self.sql("SELECT doc FROM ideas ORDER BY rowid DESC")]

    def save_idea(self, body):
        """Creates an idea when it has no id, else replaces it. Screenshots it no longer uses are deleted."""
        doc = body.model_dump()
        now = self.clock()
        if doc['id']:
            old = self.one('SELECT doc FROM ideas WHERE id=?', doc['id'])
            if not old:
                raise ValueError('This idea was deleted.')
            old = json.loads(old)
            doc['created'] = old['created']
        else:
            doc['id'] = secrets.token_hex(8)
            doc['created'] = now
            old = None
        doc['updated'] = now
        self.sql('INSERT INTO ideas VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc', (doc['id'], json.dumps(doc)))
        if old:
            self.unused_shots(set(old['shots']) - set(doc['shots']))
        return doc

    def delete_idea(self, key):
        old = self.one('SELECT doc FROM ideas WHERE id=?', key)
        self.sql('DELETE FROM ideas WHERE id=?', (key,))
        if old:
            self.unused_shots(set(json.loads(old)['shots']))
        return {}

    def guidelines(self):
        return [json.loads(r[0]) for r in self.sql("SELECT doc FROM guidelines ORDER BY rowid DESC")]

    def save_guideline(self, body):
        """Creates a guideline when it has no id, else replaces it."""
        doc = body.model_dump()
        now = self.clock()
        if doc['id']:
            old = self.one('SELECT doc FROM guidelines WHERE id=?', doc['id'])
            if not old:
                raise ValueError('This guideline was deleted.')
            old = json.loads(old)
            if old.get('locked') and doc['locked'] and (doc['name'], doc['text']) != (old['name'], old['text']):
                raise ValueError('This guideline is locked. Unlock it to edit.')
            doc['created'] = old['created']
        else:
            doc['id'] = secrets.token_hex(8)
            doc['created'] = now
        doc['updated'] = now
        self.sql('INSERT INTO guidelines VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc',
                 (doc['id'], json.dumps(doc)))
        return doc

    def delete_guideline(self, key):
        old = self.one('SELECT doc FROM guidelines WHERE id=?', key)
        if old and json.loads(old).get('locked'):
            raise ValueError('This guideline is locked. Unlock it to delete.')
        self.sql('DELETE FROM guidelines WHERE id=?', (key,))
        return {}

    def unused_shots(self, names):
        used = {s for idea in self.ideas() for s in idea['shots']}
        for name in names - used:
            (self.shots/name).unlink(missing_ok=True)

    def inbox(self):
        """Received .idea files waiting in Downloads."""
        return share.received(self.downloads, set(self.get('idea_seen', [])), self.clock())

    def seen_idea(self, key):
        """Never offer this idea file again: it was imported, sent from here, or dismissed."""
        seen = [k for k in self.get('idea_seen', []) if k != key][-999:]
        self.set('idea_seen', seen + [key])
        return {}

    def received_idea(self, name):
        return share.read_received(self.downloads, name)

    def outgoing_idea(self, name, data):
        """Writes the file to send into data/outbox, replacing the last one, and returns its path."""
        key = share.key_of(data)
        if not key:
            raise ValueError('That is not a .idea file.')
        self.outbox.mkdir(exist_ok=True)
        for old in self.outbox.glob('*.idea'):
            old.unlink(missing_ok=True)
        path = self.outbox/name
        path.write_bytes(data)
        with self.tx():
            self.seen_idea(key)
        return path

    def outgoing_guideline(self, name, text):
        """Writes a guideline's .md file into data/outbox, replacing the last one sent, and returns its path."""
        self.outbox.mkdir(exist_ok=True)
        for old in self.outbox.glob('*.md'):
            old.unlink(missing_ok=True)
        path = self.outbox/name
        path.write_text(text, encoding='utf-8', newline='')
        return path

    def save_shot(self, data):
        kind = ('png' if data.startswith(b'\x89PNG\r\n\x1a\n') else 'jpg' if data.startswith(b'\xff\xd8\xff')
                else 'webp' if data[:4] == b'RIFF' and data[8:12] == b'WEBP' else None)
        if not kind:
            raise ValueError('Paste a PNG, JPEG or WebP image.')
        name = f'{secrets.token_hex(8)}.{kind}'
        (self.shots/name).write_bytes(data)
        return dict(id=name)

    def capture(self, body):
        added = duplicates = 0
        invalid = []
        for url in body.urls:
            key = parse(url)
            if not key:
                invalid.append(url)
            elif self.video(key):
                duplicates += 1
            else:
                self.save(pending(key, body.source, self.clock()))
                self.sql("INSERT INTO jobs(id,kind) VALUES(?,'capture') ON CONFLICT(id) DO UPDATE SET kind='capture'", (key,))
                added += 1
        return dict(added=added, duplicates=duplicates, invalid=invalid)

    def claim(self):
        with self.tx():
            now = self.clock()
            if self.get('paused') or now < self.get('next', 0):
                return
            streak = self.get('streak', 0)
            job = self.sql("""SELECT j.* FROM jobs j LEFT JOIN sessions s ON j.session=s.id
                WHERE j.status='queued' AND due<=? AND
                (kind!='discovery' OR json_extract(s.doc,'$.status') IN ('active','complete'))
                ORDER BY CASE WHEN ? < 3 THEN kind!='capture' ELSE kind='capture' END, seq LIMIT 1""",
                (now, streak)).fetchone()
            if job:
                self.sql("UPDATE jobs SET status='running' WHERE id=?", (job['id'],))
                self.set('streak', streak+1 if job['kind'] == 'capture' else 0)
                # Imports and discoveries wait 3-4 s (jittered); refreshes keep the configured pace.
                gap = random.uniform(3, 4) if job['kind'] in ('capture', 'discovery') else self.get('pace', self.settings.interval)
                self.set('next', now + (.2 if self.fixture else gap))
                return dict(job)

    def baseline(self, channel, ttl):
        if not channel:
            return []
        now = self.clock()
        with self.tx():
            cached = self.sql("SELECT at, uploads FROM channels WHERE id=?", (channel,)).fetchone()
            if cached and 0 <= now-cached['at'] < ttl*3600:
                return json.loads(cached['uploads'])
        rows = self.extractor.uploads(channel, now)
        with self.tx():
            self.sql("INSERT OR REPLACE INTO channels VALUES(?,?,?)", (channel, now, json.dumps(rows)))
        return rows

    def observations(self, channel):
        if not channel:
            return []
        return self.sql("""SELECT v.id,json_extract(v.doc,'$.published'),s.at,s.views
            FROM snapshots s JOIN videos v ON v.id=s.id
            WHERE json_extract(v.doc,'$.channel_id')=? AND json_extract(v.doc,'$.eligible')=1""", (channel,))

    def tick(self):
        job = self.claim()
        if not job:
            return False
        key = job['id']
        with self.tx():
            settings = self.settings
            if job['kind'] == 'discovery':
                settings = Settings(**self.get(job['session']))
        now = self.clock()
        error = None
        result = None
        try:
            result = self.extractor.details(key, now)
            rows = self.baseline(result['channel_id'], settings.ttl)
            if result.get('eligible') is None and any(r['id'] == key and r['eligible'] for r in rows):
                result['eligible'] = True
            result.update(score(key, result['views'], rows, settings))
            result['thumbnail_url'] = thumbnail_url(key)
            if self.extractor.thumbnail(key, self.thumbs):
                result['thumbnail'] = '/thumb/' + key
        except Restricted:
            error = 'Access restricted. Stop requests, resolve the restriction, then resume and retry manually.'
            with self.tx():
                self.set('paused', error)
        except ExtractionError as exc:
            error = str(exc)
            if isinstance(exc, Transient) and job['tries'] < settings.retries:
                with self.tx():
                    self.sql("UPDATE jobs SET status='queued',due=?,tries=tries+1 WHERE id=?",
                             (self.clock()+60*2**job['tries'], key))
                return True
        except Exception:
            error = 'Metadata unavailable. Check the connection and extractor installation, then retry.'
        with self.tx():
            current = self.sql("SELECT * FROM jobs WHERE id=? AND status='running'", (key,)).fetchone()
            if current:
                self.finish(current, result, error, settings)
        return True

    def finish(self, job, result, error, settings):
        key = job['id']
        now = self.clock()
        video = self.video(key)
        automatic = job['kind'] == 'discovery'
        saved = False
        if error:
            failures = self.get('failures', 0)+1
            self.set('failures', failures)
            if failures >= 3 and not self.get('paused'):
                self.set('paused', 'Three consecutive extraction failures. Check connectivity and yt-dlp before resuming.')
            if video:
                video.update(status='error', error=error)
                self.save(video)
        else:
            self.set('failures', 0)
            if not automatic or qualifies(result, now, settings):
                if not video:
                    # Discoveries wait in Discovery > Review until you add or dismiss them.
                    video = dict(pending(key, 'discovery', now), review=automatic)
                video.update(result, status='ready', error=None, refreshed=now)
                video['smart'] = smart_score(video, self.observations(video['channel_id']), now, settings)
                if video['raw'] is not None:
                    video['peak'] = max(video['peak'] or 0, video['raw'])
                self.save(video)
                self.sql("INSERT INTO snapshots VALUES(?,?,?,?,?)",
                         (key, now, video['views'], video['raw'], video['smart']))
                saved = True
        self.sql("DELETE FROM jobs WHERE id=?", (key,))
        self.record(job, error, saved)

    def record(self, job, error, saved):



        if job['kind'] == 'refresh':
            stats = self.get('batch')
            stats['failed' if error else 'completed'] += 1
            self.set('batch', stats)
            if not self.one("SELECT 1 FROM jobs WHERE kind='refresh'"):
                self.set('pace', self.settings.interval)
        if job['session']:
            session = self.session(job['session'])
            if job['kind'] == 'discovery':
                session['analysed'] += 1
                session['failed' if error else 'saved' if saved else 'skipped'] += 1
            else:
                session['skipped'] += 1
            self.save_session(session)

    def edit(self, body):
        video = self.video(body.id)
        if not video:
            raise ValueError("Video not found")
        if body.reject:
            if video['source'] != 'discovery':
                raise ValueError("Only discoveries can be rejected")
            self.sql("INSERT OR IGNORE INTO rejected VALUES(?)", (body.id,))
            self.sql("DELETE FROM videos WHERE id=?", (body.id,))
            if self.one("SELECT 1 FROM jobs WHERE id=? AND kind='refresh'", body.id):
                stats = self.get('batch')
                stats['skipped'] += 1
                self.set('batch', stats)
            self.sql("DELETE FROM jobs WHERE id=?", (body.id,))
        else:
            video.update(body.model_dump(exclude_unset=True, exclude={'reject'}))
            self.save(video)
        return {}

    def review(self, body):
        """Adds found videos to the library, or dismisses them so discovery will not offer them again."""
        waiting = [key for key in dict.fromkeys(body.ids) if (self.video(key) or {}).get('review')]
        if body.action == 'dismiss':
            self.delete(waiting)
        else:
            for key in waiting:
                video = self.video(key)
                video['review'] = False
                self.save(video)
        return dict(count=len(waiting))

    def delete(self, ids):
        """Removes videos with their history, queued jobs and thumbnails. Discovery will not add them back;
        pasting a link adds one again."""
        deleted = 0
        for key in dict.fromkeys(ids):
            if not self.video(key):
                continue
            if self.one("SELECT 1 FROM jobs WHERE id=? AND kind='refresh'", key):
                stats = self.get('batch')
                stats['skipped'] += 1
                self.set('batch', stats)
            self.sql("DELETE FROM jobs WHERE id=?", (key,))  # a running job then finds nothing to save
            self.sql("DELETE FROM snapshots WHERE id=?", (key,))
            self.sql("DELETE FROM videos WHERE id=?", (key,))
            self.sql("INSERT OR IGNORE INTO rejected VALUES(?)", (key,))
            thumbnail_path(self.thumbs, key).unlink(missing_ok=True)
            deleted += 1
        return dict(deleted=deleted)

    def queue(self):
        stats = self.get('batch', dict(completed=0, skipped=0, failed=0))
        stats.update(queued=0, running=0)
        for status, n in self.sql("SELECT status,count(*) FROM jobs WHERE kind='refresh' GROUP BY status"):
            stats[status] = n
        reason = self.get('paused', '')
        delay = max(0, self.get('next', 0)-self.clock())
        eta = int(delay + max(0, stats['queued']-1)*self.get('pace', self.settings.interval)) if stats['queued'] else 0
        return dict(stats, paused=bool(reason), reason=reason, eta=eta)

    def refresh(self, body):
        if self.one("SELECT 1 FROM jobs WHERE kind='refresh'"):
            raise ValueError("A refresh is already in progress. Finish or cancel it first.")
        keys = dict.fromkeys(body.ids) if body.ids is not None else [
            v['id'] for v in self.library() if not v['archived'] and not v.get('review')]
        skipped = 0
        for key in keys:
            v = self.video(key)
            if not v or (not body.force and v['refreshed'] is not None and self.clock()-v['refreshed'] < 86400):
                skipped += 1
            elif not self.sql("INSERT OR IGNORE INTO jobs(id,kind) VALUES(?,'refresh')", (key,)).rowcount:
                skipped += 1
        count = len(keys)-skipped
        # Spread medium/large batches across at least ~20 minutes; small requests remain interactive.
        pace = max(self.settings.interval, int(1200/count)) if count >= 20 else self.settings.interval
        self.set('pace', pace)
        self.set('batch', dict(completed=0, failed=0, skipped=skipped))
        return self.queue()

    def retry(self, key):
        video = self.video(key)
        if not video or video['status'] != 'error':
            raise ValueError("Retry is only available for failed videos")
        if self.sql("INSERT OR IGNORE INTO jobs(id,kind) VALUES(?,'capture')", (key,)).rowcount:
            video.update(status='pending', error=None)
            self.save(video)
        return {}

    def control(self, action):
        if action == 'resume':
            self.set('paused', '')
            self.set('failures', 0)
        elif action == 'pause':
            if not self.get('paused'):
                self.set('paused', 'Queue paused by user.')
        else:
            count = self.sql("DELETE FROM jobs WHERE kind='refresh'").rowcount
            if count:
                stats = self.get('batch')
                stats['skipped'] += count
                self.set('batch', stats)
                self.set('pace', self.settings.interval)
            if self.get('paused','').startswith('Interrupted refresh'):
                self.set('paused', '')
        return self.queue()

    def session(self, sid):
        doc = self.one("SELECT doc FROM sessions WHERE id=?", sid)
        if not doc:
            raise ValueError('Unknown session')
        return json.loads(doc)

    def discovery(self, body):
        action = body.action
        if action == 'start':
            if any(s['status'] in ('active','paused') for s in self.sessions()):
                raise ValueError('Resume or stop the existing discovery first.')
            sid = secrets.token_hex(8)
            s = dict(id=sid, started=self.clock(), status='active', rounds=0, encountered=0,
                     shortlisted=0, analysed=0, saved=0, skipped=0, failed=0)
            self.set(sid, self.settings.model_dump())
        else:
            sid = body.id
            s = self.session(sid)
            if action == 'collect' and body.round and body.round <= s['rounds']:
                return s
            if s['status'] in ('stopped','complete'):
                if action == 'stop' and s['status'] == 'complete':
                    # Collection may have ended with pending analyses.
                    pass
                else:
                    return s
            if action == 'collect':
                if s['status'] != 'active' or body.items is None or body.round != s['rounds']+1:
                    raise ValueError('Resume and collect the next round.')
                self.collect(s, body.items)
            elif action == 'finish':
                s['status'] = 'complete'  # the feed ran out; videos already found are still analysed
            elif action == 'stop':
                s['status'] = 'stopped'
                s['skipped'] += self.sql("DELETE FROM jobs WHERE kind='discovery' AND session=?", (sid,)).rowcount
            else:
                s['status'] = 'active' if action == 'resume' else 'paused'
        self.save_session(s)
        return s

    def collect(self, s, items):
        settings = Settings(**self.get(s['id']))
        s['rounds'] += 1
        for item in items:
            if s['encountered'] >= settings.candidates or s['shortlisted'] >= settings.extractions:
                break
            if not self.sql('INSERT OR IGNORE INTO seen VALUES(?,?)', (s['id'],item.id)).rowcount:
                continue
            s['encountered'] += 1
            if ((item.views is not None and item.views < settings.min_views)
                    or (settings.days and item.days is not None and item.days > settings.days)
                    or self.video(item.id) or self.one("SELECT 1 FROM rejected WHERE id=?", item.id)
                    or not self.sql("INSERT OR IGNORE INTO jobs(id,kind,session) VALUES(?,'discovery',?)",
                                    (item.id,s['id'])).rowcount):
                s['skipped'] += 1
            else:
                s['shortlisted'] += 1
        if (s['rounds'] >= settings.rounds or s['encountered'] >= settings.candidates
                or s['shortlisted'] >= settings.extractions):
            s['status'] = 'complete'

    def backup(self):
        directory = self.root/'backups'
        directory.mkdir(exist_ok=True)
        path = directory/f'library-{int(self.clock())}.db'
        temp = path.with_suffix('.tmp')
        with self.lock:
            dest = sqlite3.connect(temp)
            try:
                self.db.backup(dest)
            finally:
                dest.close()
            temp.replace(path)
            for old in sorted(directory.glob("library-*.db"), reverse=True)[7:]:
                old.unlink()
            self.last_backup = self.clock()
        return path

