"""Metadata adapters. Production metadata calls run in a time-bounded child."""
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler

from domain import canonical, ChannelID, DAY, ID, valid_views


class Restricted(Exception):
    pass


class ExtractionError(Exception):
    pass


class Transient(ExtractionError):
    pass


class Extractor(Protocol):
    def details(self, key, now) -> dict: ...
    def uploads(self, channel, now) -> list: ...
    def thumbnail(self, key, directory) -> bool: ...


class Fixture:
    def __init__(self):
        self.attempts = {}

    def details(self, key, now):
        self.attempts[key] = self.attempts.get(key, 0) + 1
        if key.startswith('FAIL') and self.attempts[key] == 1:
            raise ExtractionError("Fixture unavailable. Retry this video.")
        cid = "UC" + key[0] * 22
        return dict(title='Video ' + key, channel='Studio ' + key[0], channel_id=cid,
                    channel_url='https://www.youtube.com/channel/' + cid,
                    duration=600, published=now - 10 * DAY, views=40000 + ord(key[0])*100,
                    eligible=True)

    def uploads(self, channel, now):
        return [dict(id=f'C{i:010d}', eligible=True, views=10000) for i in range(21)]

    def thumbnail(self, key, directory):
        return False


def eligible(data, listing):
    # The channel Videos tab is evidence of format. Duration alone never qualifies.
    live = data.get('live_status')
    if (data.get('is_live') or data.get('was_live') or live not in (None, 'not_live')
            or data.get('availability') not in (None, 'public', 'unlisted')
            or data.get('is_short') or data.get('is_shorts')
            or any('/shorts/' in str(data.get(k)) for k in ('url', 'webpage_url', 'original_url'))
            or str(data.get('title', '')).lower() in ('[private video]', '[deleted video]')):
        return False
    if not data.get('duration') or not data.get('title'):
        return None
    if listing:
        return True
    if live == 'not_live' and (data.get('is_short') is False or data.get('is_shorts') is False
                               or any((fmt.get('width') or 0) > (fmt.get('height') or 0) > 0
                                      for fmt in [data, *(data.get('formats') or [])])):
        return True
    return None


def normalize(data, listing=False):
    key = data.get('id', '')
    if not re.fullmatch(ID, key or ''):
        raise ExtractionError("Missing video ID. Check the link.")
    views = data.get('view_count')
    row = dict(id=key, eligible=eligible(data, listing), views=views if valid_views(views) else None)
    if listing:
        return row
    if data.get('availability') in ('private', 'needs_auth', 'subscriber_only', 'premium_only'):
        raise ExtractionError("Video unavailable publicly. Check access before retrying.")
    cid = data.get('channel_id')
    if not re.fullmatch(ChannelID, cid or ''):
        cid = None
    published = data.get('timestamp')
    if not published and data.get('upload_date'):
        published = int(datetime.strptime(data['upload_date'], '%Y%m%d').replace(tzinfo=timezone.utc).timestamp())
    return dict(row, title=data.get('title'), channel=data.get('channel') or data.get('uploader'),
                channel_id=cid, channel_url='https://www.youtube.com/channel/' + cid if cid else None,
                published=published, duration=data.get('duration'))


def classify(error):
    msg = str(error).lower()
    if any(s in msg for s in ('429', '403', 'captcha', 'sign in', 'confirm you', 'blocked',
                              'too many request', 'rate limit', 'forbidden', 'not a bot', 'access denied')):
        return 'restricted'
    if any(s in msg for s in ('timeout', 'timed out', 'connection', 'network', 'temporar', '503', '502')):
        return 'transient'
    return 'failed'


def child(kind, key):
    import yt_dlp
    listing = kind == 'uploads'
    if listing:
        if not re.fullmatch(ChannelID, key):
            raise ValueError()
        url = 'https://www.youtube.com/channel/' + key + '/videos'
    else:
        url = canonical(key)

    class Logger:
        blocked = False

        def debug(self, msg):
            pass

        def warning(self, msg):
            if classify(msg) == 'restricted':
                self.blocked = True
                raise Restricted()

        error = warning

    logger = Logger()
    opts = dict(quiet=True, skip_download=True, proxy='', cachedir=False, logger=logger,
                socket_timeout=12, retries=0, extractor_retries=0, fragment_retries=0,
                noplaylist=not listing, extract_flat=True, playlistend=40, ignore_no_formats_error=True)
    with yt_dlp.YoutubeDL(opts) as ydl:
        data = ydl.extract_info(url, download=False, process=listing,
                                ie_key='YoutubeTab' if listing else 'Youtube')
        if logger.blocked:
            raise Restricted()
        if listing:
            return [normalize(row, True) for row in data['entries'] if row and re.fullmatch(ID, row.get('id') or '')]
        if data.get('id') != key or data.get('_type', 'video') != 'video' or not data.get('title'):
            raise ExtractionError()
        return normalize(data)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def thumbnail_url(key):
    canonical(key)
    return f'https://i.ytimg.com/vi/{key}/hqdefault.jpg'


def thumbnail_path(directory, key):
    # Video IDs are case sensitive even when the Windows filesystem is not.
    return directory / (key.encode('ascii').hex() + '.jpg')


class Youtube:
    def call(self, kind, key):
        try:
            result = subprocess.run([sys.executable, str(Path(__file__).resolve()), kind, key],
                                    timeout=55, capture_output=True, stdin=subprocess.DEVNULL,
                                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            response = json.loads(result.stdout)
        except (subprocess.TimeoutExpired, ValueError):
            raise Transient("Metadata process timed out or failed. Check connection.")
        if 'value' in response:
            return response['value']
        if response['error'] == 'restricted':
            raise Restricted()
        if response['error'] == 'transient':
            raise Transient("Network error. Check connection and retry.")
        raise ExtractionError("Public metadata unavailable. Check video/channel access or update yt-dlp and retry.")

    def details(self, key, now):
        return self.call('details', key)

    def uploads(self, channel, now):
        return self.call('uploads', channel)

    def thumbnail(self, key, directory):
        url = thumbnail_url(key)
        path = thumbnail_path(directory, key)
        if path.exists():
            return True
        try:
            with build_opener(ProxyHandler({}), NoRedirect()).open(url, timeout=6) as r:
                data = r.read(1500001)
                if data.startswith(b'\xff\xd8\xff') and len(data) <= 1500000:
                    tmp = path.with_suffix('.tmp')
                    tmp.write_bytes(data)
                    tmp.replace(path)
                    return True
        except OSError as exc:
            if getattr(exc, 'code', None) in (403, 429):
                raise Restricted()
        return False


if __name__ == '__main__':
    try:
        print(json.dumps({'value': child(*sys.argv[1:])}))
    except Exception as exc:
        print(json.dumps({'error': 'restricted' if isinstance(exc, Restricted) else classify(exc)}))

