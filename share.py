"""Sending ideas through chat apps without saving files by hand.

Sending puts a .idea file on the Windows clipboard, the way File Explorer's Copy does, so it can
be pasted straight into WhatsApp Web. Receiving looks in the Downloads folder, where browsers put
files clicked in a chat, for .idea files this computer has not already imported, sent or dismissed.
Each file is known by the SHA-256 written in its header, so a renamed or re-downloaded copy of the
same idea is still recognised.
"""
import os
import re
import subprocess
import sys
from pathlib import Path

MAGIC = b'OUTLIER-IDEA 1\n'
HEAD = len(MAGIC) + 4 + 32
NAME = re.compile(r'[^\\/:*?"<>|\x00-\x1f]{1,120}\.idea')
KEY = re.compile(r'[a-f0-9]{64}')


def downloads_folder():
    """The user's Downloads folder, following Windows if it was moved (for example into OneDrive)."""
    if sys.platform == 'win32':
        try:
            import ctypes
            import uuid
            from ctypes import wintypes

            class GUID(ctypes.Structure):
                _fields_ = [('a', wintypes.DWORD), ('b', wintypes.WORD), ('c', wintypes.WORD), ('d', ctypes.c_ubyte * 8)]
            raw = uuid.UUID('374DE290-123F-4565-9164-39C4925E467B')  # FOLDERID_Downloads
            folder = GUID(raw.fields[0], raw.fields[1], raw.fields[2], (ctypes.c_ubyte * 8)(*raw.bytes[8:]))
            path = ctypes.c_wchar_p()
            if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(folder), 0, None, ctypes.byref(path)) == 0:
                try:
                    return Path(path.value)
                finally:
                    ctypes.windll.ole32.CoTaskMemFree(path)
        except (OSError, AttributeError, ValueError):
            pass
    return Path.home() / 'Downloads'


def key_of(head):
    """The checksum a .idea file carries, or None when the bytes are not a .idea file."""
    return head[len(MAGIC) + 4:HEAD].hex() if len(head) >= HEAD and head.startswith(MAGIC) else None


def received(folder, seen, now, days=14, limit=10):
    """Recent .idea files in folder that are not in seen, newest first, one per idea."""
    found = {}
    try:
        paths = list(Path(folder).glob('*.idea'))
    except OSError:
        return []
    for path in paths:
        try:
            info = path.stat()
            if not path.is_file() or now - info.st_mtime > days * 86400:
                continue
            with open(path, 'rb') as f:
                key = key_of(f.read(HEAD))
        except OSError:
            continue
        if key and key not in seen and (key not in found or found[key]['modified'] < info.st_mtime):
            found[key] = dict(name=path.name, size=info.st_size, modified=info.st_mtime, key=key)
    return sorted(found.values(), key=lambda f: -f['modified'])[:limit]


def read_received(folder, name, limit=500 * 2**20):
    if not NAME.fullmatch(name):
        raise ValueError('That file name is not allowed.')
    path = Path(folder) / name
    if not path.is_file():
        raise ValueError('That file is no longer in your Downloads folder.')
    if path.stat().st_size > limit:
        raise ValueError('That file is too large.')
    return path.read_bytes()


def copy_file(path, fallback='Save as .idea', what='idea'):
    """Puts the file on the Windows clipboard as a file, ready to paste into a chat."""
    if sys.platform != 'win32':
        raise ValueError(f'Copying files to the clipboard works on Windows only. Use {fallback} instead.')
    env = dict(os.environ, OUTLIER_CLIP=str(path))  # passed as data, never as part of the command
    try:
        done = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command',
                               'Set-Clipboard -LiteralPath $env:OUTLIER_CLIP'],
                              env=env, capture_output=True, timeout=20, creationflags=0x08000000)  # no console window
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError(f'Could not copy the {what}. Use {fallback} instead.')
    if done.returncode:
        raise ValueError(f'Could not copy the {what}. Use {fallback} instead.')
