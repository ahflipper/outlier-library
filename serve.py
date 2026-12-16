"""Loopback-only production server and isolated fixture entry point."""
import argparse
import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
import re
import secrets
import socket
import sys
import http.client
import webbrowser
import threading
import time

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import base64
import binascii

from domain import (Capture, Control, Delete, Discovery, Review, Edit, Guideline, GuidelineCopy, Idea, IdeaCopy, IdeaKey, IdeaRef, InboxFile, Refresh, Settings, Shot,
                    VideoRef, ID, pending, score)
import share
from extract import Fixture, Youtube, thumbnail_path
from store import Store

HOME = Path(__file__).resolve().parent
EXTENSION = r'chrome-extension://[a-p]{32}'


def worker(db, stop):
    while not stop.is_set():
        try:
            if db.clock()-db.last_backup >= 86400:
                db.backup()
            if not db.tick():
                stop.wait(.15 if db.fixture else .4)
        except Exception:
            logging.error("Queue interrupted. Restart the app to recover the job.")
            with db.tx():
                db.set('paused', 'Unexpected processing error. Restart to recover the queue.')
            break


def application(db, port=8765, run_worker=False):
    host = f'127.0.0.1:{port}'
    origin = f'http://{host}'

    @asynccontextmanager
    async def lifetime(app):
        if run_worker:
            db.backup()
            stop = threading.Event()
            thread = threading.Thread(target=worker, args=(db,stop), daemon=True)
            thread.start()
        yield
        if run_worker:
            stop.set()
            await asyncio.to_thread(thread.join, 2)
            if not thread.is_alive():
                db.db.close()

    app = FastAPI(lifespan=lifetime, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(CORSMiddleware, allow_origin_regex=EXTENSION, allow_methods=['GET','POST'],
                       allow_headers=['Authorization','Content-Type'])

    def denied():
        return JSONResponse(dict(detail='Pair with the local app to continue.'), 403)

    @app.middleware('http')
    async def protect(request: Request, call_next):
        headers = request.headers
        source = headers.get('origin')
        path = request.url.path
        if headers.get('host') != host or (source and source != origin and not re.fullmatch(EXTENSION, source)):
            return denied()
        if path == '/api/token':
            if source not in (None, origin) or headers.get('sec-fetch-site') != 'same-origin':
                return denied()
        elif path.startswith('/api/') and request.method != 'OPTIONS':
            if not secrets.compare_digest(headers.get('authorization','').encode(), ('Bearer '+db.token).encode()):
                return denied()
        if request.method == 'POST' and headers.get('content-type','').split(';')[0] != 'application/json':
            return JSONResponse(dict(detail='Send JSON.'),415)
        response = await call_next(request)
        response.headers.update({
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store' if path.startswith('/api/') else 'no-cache',
        })
        return response

    @app.exception_handler(RequestValidationError)
    async def malformed(request, exc):
        error = exc.errors()[0]
        return JSONResponse(dict(detail='Invalid '+'.'.join(map(str,error['loc']))+' — '+error['msg']),422)

    @app.exception_handler(ValueError)
    async def invalid(request, exc):
        return JSONResponse(dict(detail=str(exc)),400)

    @app.get('/api/token')
    def token():
        return dict(token=db.token)

    @app.get('/health')
    def health():
        return {'service': 'outlier-library'}

    @app.post('/api/shutdown')
    def shutdown(request: Request):
        # Only the library page may close the server, not the paired extension.
        if request.headers.get('origin') not in (None, origin):
            return denied()
        stop = getattr(app.state, 'shutdown', None)
        if stop is None:
            return JSONResponse(dict(detail='This server cannot be closed from the page.'), 409)
        stop()
        return dict(stopping=True)

    @app.get('/api/state')
    def state():
        with db.tx():
            data = dict(settings=db.settings.model_dump(), queue=db.queue(), sessions=db.sessions(), videos=db.library(),
                        ideas=db.ideas(), inbox=db.inbox(), guidelines=db.guidelines())
        return JSONResponse(data)

    @app.get('/api/discovery')
    def discovery_state():
        with db.tx():
            sessions = db.sessions()
            settings = db.settings.model_dump()
            if sessions and sessions[0]['status'] in ('active','paused'):
                settings = db.get(sessions[0]['id'])
            return dict(settings=settings, queue=db.queue(), sessions=sessions)

    @app.post('/api/capture')
    def capture(body: Capture):
        with db.tx():
            return db.capture(body)

    @app.post('/api/discovery')
    def discovery(body: Discovery):
        with db.tx():
            return db.discovery(body)

    @app.post('/api/video')
    def edit(body: Edit):
        with db.tx():
            return db.edit(body)

    @app.post('/api/settings')
    def settings(body: Settings):
        with db.tx():
            db.set('settings', body.model_dump())
            if not db.one("SELECT 1 FROM jobs WHERE kind='refresh'"):
                db.set('pace', body.interval)
            return body

    @app.post('/api/refresh')
    def refresh(body: Refresh):
        with db.tx():
            return db.refresh(body)

    @app.post('/api/review')
    def review(body: Review):
        with db.tx():
            return db.review(body)

    @app.post('/api/delete')
    def delete(body: Delete):
        with db.tx():
            return db.delete(body.ids)

    @app.post('/api/retry')
    def retry(body: VideoRef):
        with db.tx():
            return db.retry(body.id)

    @app.post('/api/queue')
    def queue(body: Control):
        with db.tx():
            return db.control(body.action)

    @app.post('/api/idea')
    def idea(body: Idea):
        with db.tx():
            return db.save_idea(body)

    @app.post('/api/guideline')
    def guideline(body: Guideline):
        with db.tx():
            return db.save_guideline(body)

    @app.post('/api/guideline/copy')
    def copy_guideline(body: GuidelineCopy):
        share.copy_file(db.outgoing_guideline(body.name, body.text), 'Save as .md', 'guideline')
        return {}

    @app.post('/api/guideline/delete')
    def delete_guideline(body: IdeaRef):
        with db.tx():
            return db.delete_guideline(body.id)

    @app.post('/api/idea/delete')
    def delete_idea(body: IdeaRef):
        with db.tx():
            return db.delete_idea(body.id)

    @app.post('/api/idea/copy')
    def copy_idea(body: IdeaCopy):
        try:
            data = base64.b64decode(body.data, validate=True)
        except binascii.Error:
            raise ValueError('The idea could not be read.')
        share.copy_file(db.outgoing_idea(body.name, data))
        return {}

    @app.post('/api/inbox/read')
    def read_inbox(body: InboxFile):
        return dict(data=base64.b64encode(db.received_idea(body.name)).decode())

    @app.post('/api/inbox/seen')
    def seen_inbox(body: IdeaKey):
        with db.tx():
            return db.seen_idea(body.key)

    @app.post('/api/shot')
    def shot(body: Shot):
        try:
            data = base64.b64decode(body.data, validate=True)
        except binascii.Error:
            raise ValueError('The image could not be read.')
        return db.save_shot(data)

    @app.get('/shot/{name}')
    def shot_file(name: str):
        if re.fullmatch(r'[a-f0-9]{16}\.(png|jpg|webp)', name) and (db.shots/name).is_file():
            kind = name.rsplit('.', 1)[1]
            return FileResponse(db.shots/name, media_type='image/'+('jpeg' if kind == 'jpg' else kind))
        return JSONResponse({}, 404)

    @app.get('/thumb/{key}')
    def thumb(key: str):
        if re.fullmatch(ID, key) and thumbnail_path(db.thumbs,key).is_file():
            return FileResponse(thumbnail_path(db.thumbs,key), media_type='image/jpeg')
        return JSONResponse({},404)

    app.mount('/', StaticFiles(directory=HOME/'frontend'/'dist', html=True, check_dir=False))
    return app


def seed(db, count):
    now = time.time()
    with db.tx():
        if db.one("SELECT 1 FROM videos"):
            return
        for i in range(count):
            key = f'S{i:010d}'
            video = pending(key, 'manual', now-i)
            video.update(db.extractor.details(key, now))
            video.update(score(key, video['views'], db.extractor.uploads(video['channel_id'], now), Settings()))
            video.update(status='ready', refreshed=now, peak=video['raw'])
            db.save(video)
            db.sql("INSERT INTO snapshots VALUES(?,?,?,?,NULL)", (key, now, video['views'], video['raw']))


def windowless():
    """True under pythonw.exe (the taskbar shortcut), where there is no console to report to."""
    return sys.stdout is None


def alert(message):
    import ctypes
    ctypes.windll.user32.MessageBoxW(None, message, 'Outlier Library', 0x10 | 0x10000)  # error icon, foreground


def main():
    quiet = windowless()
    parser = argparse.ArgumentParser()
    parser.add_argument('--fixture', type=Path)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--seed', type=int, default=0)
    parser.add_argument('--launch', action='store_true')
    args = parser.parse_args()
    address = ('127.0.0.1',args.port)
    url = f'http://127.0.0.1:{args.port}/'

    def fail(message):
        if quiet:
            alert(message)
        parser.error(message)

    if not (HOME/'frontend'/'dist'/'index.html').exists():
        fail('Missing production build. See README.md.')
    sock = socket.socket()
    if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
        sock.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
    try:
        sock.bind(address)
    except OSError:
        sock.close()
        try:
            conn = http.client.HTTPConnection(*address,timeout=2)
            conn.request('GET','/health')
            if conn.getresponse().read(128) == b'{"service":"outlier-library"}' and not args.fixture:
                print('Already running at',url)
                if args.launch:
                    webbrowser.open(url)
                return
        except (OSError,http.client.HTTPException):
            pass
        fail(f'Port {args.port} is already used by another program. Close it and try again.')
    if args.fixture and args.fixture.resolve() == (HOME/'data').resolve():
        parser.error('Fixture directory must be separate')
    folder = args.fixture or HOME/'data'
    if quiet:
        # No console: keep this session's output in a log beside the library database.
        folder.mkdir(parents=True, exist_ok=True)
        sys.stdout = sys.stderr = open(folder/'server.log', 'w', encoding='utf8', buffering=1)
    if args.fixture:
        db = Store(args.fixture, Fixture(), fixture=True)
        if args.seed:
            seed(db, args.seed)
    else:
        db = Store(folder, Youtube())
    app = application(db,args.port,True)
    config = uvicorn.Config(app,host=address[0],port=args.port,proxy_headers=False,access_log=False)
    server = uvicorn.Server(config)
    app.state.shutdown = lambda: setattr(server, 'should_exit', True)
    if args.launch:
        def open_library():
            while not server.started:
                time.sleep(.1)
            webbrowser.open(url)
        threading.Thread(target=open_library,daemon=True).start()
    print('Outlier Library',url,'- close it from the page, or press Ctrl+C here.',flush=True)
    server.run(sockets=[sock])
    if not server.started:
        if quiet:
            alert(f'Outlier Library could not start. Details are in {folder/"server.log"}')
        sys.exit(1)


if __name__ == '__main__':
    started_quiet = windowless()
    try:
        main()
    except Exception:
        if not started_quiet:
            raise
        logging.exception('Outlier Library stopped unexpectedly')  # lands in server.log once redirected
        alert('Outlier Library could not start. Details are in data\\server.log')
        sys.exit(1)

