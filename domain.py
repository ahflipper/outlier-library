"""Validation and deterministic calculations. Times are UTC epoch seconds."""
import re
from statistics import median, mean
from urllib.parse import urlsplit, parse_qs
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

DAY = 86400
ID = r'^[A-Za-z0-9_-]{11}$'
VideoID = Annotated[str, Field(pattern=ID)]
ChannelID = r'UC[A-Za-z0-9_-]{22}'
HOSTS = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'}


def parse(url):
    url = url.strip()
    if re.search(r'[\x00-\x20\\\x7f]', url):
        return None
    try:
        parts = urlsplit(url if '://' in url else 'https://' + url)
    except ValueError:
        return None
    if parts.scheme not in ('https', 'http'):
        return None
    host = parts.netloc.lower()
    if host in HOSTS and parts.path == '/watch':
        ids = parse_qs(parts.query, keep_blank_values=True).get('v', [])
        candidate = ids[0] if len(ids) == 1 else ''
    elif host in ('youtu.be', 'www.youtu.be'):
        candidate = parts.path[1:]
    else:
        return None
    return candidate if re.fullmatch(ID, candidate) else None


def canonical(key):
    if not re.fullmatch(ID, key):
        raise ValueError("Invalid video ID")
    return "https://www.youtube.com/watch?v=" + key


class Model(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class Capture(Model):
    urls: list[Annotated[str, Field(max_length=4096)]] = Field(min_length=1, max_length=200)
    source: Literal['manual', 'extension'] = 'manual'


class Settings(Model):
    multiplier: float = Field(2, ge=.1, le=1000)
    min_views: int = Field(20000, ge=0, le=10**12)
    days: int = Field(90, ge=0, le=36500)
    samples: int = Field(20, ge=5, le=20)
    minimum: int = Field(5, ge=5, le=20)
    rounds: int = Field(20, ge=1, le=100)
    candidates: int = Field(300, ge=1, le=1000)
    extractions: int = Field(200, ge=1, le=500)
    interval: int = Field(15, ge=10, le=3600)
    ttl: int = Field(24, ge=1, le=168)
    retries: int = Field(2, ge=0, le=4)

    @model_validator(mode='after')
    def compatible(self):
        if self.minimum > self.samples:
            raise ValueError("Minimum cannot exceed sample size")
        return self


def valid_views(value):
    return type(value) is int and value >= 0


def score(key, views, uploads, settings):
    counts = []
    seen = {key}
    for row in uploads:  # newest first
        if (row.get('eligible') is True and row.get('id') not in seen
                and row.get('id') and valid_views(row.get('views'))):
            seen.add(row['id'])
            counts.append(row['views'])
            if len(counts) == settings.samples:
                break
    mid = median(counts) if counts else None
    raw = views / mid if mid and valid_views(views) and views else None
    return dict(median=mid, mean=mean(counts) if counts else None, sample=len(counts),
                raw=raw, confidence='high' if raw and len(counts) >= settings.minimum else 'low')


def smart_score(video, observations, now, settings):
    """Closest observed age per distinct eligible peer, within 10% (at least one day)."""
    if not video.get('views') or not video.get('published'):
        return None
    age = now - video['published']
    best = {}
    for peer, published, at, views in observations:
        if peer == video['id'] or not published or at < published or not valid_views(views):
            continue
        delta = abs(at - published - age)
        if delta <= max(DAY, age * .1) and (peer not in best or best[peer][0] > delta):
            best[peer] = (delta, views)
    if len(best) < settings.minimum:
        return None
    mid = median([v for _, v in sorted(best.values())[:settings.samples]])
    return video['views'] / mid if mid else None


def qualifies(video, now, settings):
    date = video.get('published')
    return bool(video.get('eligible') is True and date and 0 <= now - date
                and (not settings.days or now - date <= settings.days * DAY)
                and video['sample'] >= settings.minimum and video['raw'] is not None
                and video['raw'] >= settings.multiplier and video['views'] >= settings.min_views)


def pending(key, source, now):
    unknown = 'title channel channel_id channel_url thumbnail thumbnail_url published duration views median mean sample raw smart confidence peak refreshed error eligible'
    return dict(dict.fromkeys(unknown.split()), id=key, url=canonical(key), source=source,
                added=now, status='pending', notes='', used=False, archived=False,
                fresh=source == 'discovery')



class VideoRef(Model):
    id: VideoID


class Edit(VideoRef):
    notes: str = Field('', max_length=20000)
    used: bool = False
    archived: bool = False
    fresh: bool = False
    reject: bool = False


class Review(Model):
    ids: list[VideoID] = Field(min_length=1, max_length=5000)
    action: Literal['add', 'dismiss']


class Delete(Model):
    ids: list[VideoID] = Field(min_length=1, max_length=5000)


class Refresh(Model):
    ids: list[VideoID] | None = Field(None, max_length=5000)
    force: bool = False


class Control(Model):
    action: Literal['pause', 'resume', 'cancel']


class Item(VideoRef):
    views: int | None = Field(None, ge=0, le=10**15)
    days: float | None = Field(None, ge=0, le=10**6)


class Discovery(Model):
    action: Literal['start','pause','resume','stop','collect','finish']
    id: str | None = Field(None, pattern=r'^[a-f0-9]{16}$')
    items: list[Item] | None = Field(None, max_length=1000)
    round: int | None = Field(None, ge=1, le=100)



# Idea Board. Screenshots are stored as files named <16 hex>.<png|jpg|webp>.
ShotID = Annotated[str, Field(pattern=r'^[a-f0-9]{16}\.(png|jpg|webp)$')]
IdeaID = r'^[a-f0-9]{16}$'
Line = Annotated[str, Field(max_length=500)]


class IdeaOutlier(Model):
    id: VideoID
    note: str = Field('', max_length=2000)


class Idea(Model):
    id: str | None = Field(None, pattern=IdeaID)
    topic: str = Field('', max_length=300)
    description: str = Field('', max_length=5000)
    notes: str = Field('', max_length=100000)
    titles: list[Line] = Field([], max_length=200)
    thumbnails: list[Line] = Field([], max_length=200)
    outliers: list[IdeaOutlier] = Field([], max_length=1000)
    shots: list[ShotID] = Field([], max_length=300)


class Guideline(Model):
    id: str | None = Field(None, pattern=IdeaID)
    name: str = Field('', max_length=300)
    text: str = Field('', max_length=500000)
    locked: bool = False


class GuidelineCopy(Model):
    name: str = Field(pattern=r'^[^\\/:*?"<>|\x00-\x1f]{1,120}\.md$')
    text: str = Field(max_length=500000)


class IdeaRef(Model):
    id: str = Field(pattern=IdeaID)


class Shot(Model):
    data: str = Field(min_length=8, max_length=40_000_000)  # base64 image, at most ~30 MB


class IdeaCopy(Model):
    name: str = Field(pattern=r'^[^\\/:*?"<>|\x00-\x1f]{1,120}\.idea$')
    data: str = Field(min_length=8, max_length=700_000_000)  # base64 .idea file, at most ~500 MB


class InboxFile(Model):
    name: str = Field(pattern=r'^[^\\/:*?"<>|\x00-\x1f]{1,120}\.idea$')


class IdeaKey(Model):
    key: str = Field(pattern=r'^[a-f0-9]{64}$')
