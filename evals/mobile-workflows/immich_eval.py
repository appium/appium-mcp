"""Seed and verify a dedicated local Immich 4 account. Never use a personal account."""
from copy import deepcopy
from http.client import HTTPConnection
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import struct
import time
import zlib


def swatch(rgb):
    """Deterministic solid-color PNG test data."""
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    header = struct.pack(">IIBBBBB", 640, 480, 8, 2, 0, 0, 0)
    pixels = (b"\0" + bytes(rgb) * 640) * 480
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")


class Local:
    def __init__(self, token_file, platform):
        self.token = token_file.read_text().strip()
        user = self.api("/users/me")
        if user["email"] != platform + "@example.invalid" or user.get("isAdmin"):
            raise ValueError("Expected a dedicated unprivileged benchmark account")

    def api(self, path, method="GET", data=None, mime="application/json"):
        conn = HTTPConnection("127.0.0.1", 19283, timeout=15)
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data).encode()
        try:
            conn.request(method, "/api" + path, data, {"Authorization": "Bearer " + self.token, "Content-Type": mime})
            response = conn.getresponse()
            raw = response.read()
            if response.status >= 300:
                raise RuntimeError(f"{method} {path}: HTTP {response.status}")
            return json.loads(raw) if raw else None
        finally:
            conn.close()

    def assets(self):
        return self.api("/search/metadata", "POST", {"withDeleted": True})["assets"]["items"]

    def seed(self):
        if self.assets() or self.api("/albums"):
            raise ValueError("Seed only an empty test account")
        ids = []
        for day, rgb in enumerate([(214, 54, 42), (48, 169, 91), (40, 102, 222)], 1):
            when = f"2026-03-0{day}T18:00:00.000Z"
            boundary = secrets.token_hex(16)
            payload = b""
            for field in ("fileCreatedAt", "fileModifiedAt"):
                payload += f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{when}\r\n'.encode()
            payload += (f'--{boundary}\r\nContent-Disposition: form-data; name="assetData"; filename="sample-{day}.png"'
                        '\r\nContent-Type: image/png\r\n\r\n').encode()
            payload += swatch(rgb) + f"\r\n--{boundary}--\r\n".encode()
            ids.append(self.api("/assets", "POST", payload, "multipart/form-data; boundary=" + boundary)["id"])
        self.api("/albums", "POST", dict(albumName="City walks", assetIds=[ids[1]]))

    def state(self):
        assets = {}
        for item in self.assets():
            a = self.api("/assets/" + item["id"])
            assets[a["id"]] = [a["originalFileName"], a["visibility"], a["isFavorite"],
                               a["isTrashed"], (a.get("exifInfo") or {}).get("description") or ""]
        albums = {}
        for album in self.api("/albums"):
            members = self.api("/search/metadata", "POST", {"albumIds": [album["id"]]})["assets"]["items"]
            albums[album["id"]] = [album["albumName"], album["description"], sorted(a["id"] for a in members)]
        return {"assets": assets, "albums": albums}


def expected(before, task):
    result = deepcopy(before)
    by_name = {v[0]: k for k, v in result["assets"].items()}
    newest, oldest = by_name["sample-3.png"], by_name["sample-1.png"]
    album, = result["albums"].values()
    if task == "favorite":
        result["assets"][newest][2] = True
    elif task == "archive":
        result["assets"][oldest][1] = "archive"
    elif task == "caption":
        result["assets"][newest][4] = "Blue sky"
    elif task == "album":
        result["albums"]["new"] = ["Oslo trip", "", [newest]]
    elif task == "rename":
        album[0] = "Weekend walks"
    elif task == "add":
        album[2] = sorted([*album[2], newest])
    else:
        raise ValueError(task)
    return result


def passed(before, after, task):
    result = deepcopy(after)
    if task == "album":
        extra = result["albums"].keys() - before["albums"].keys()
        if len(extra) != 1:
            return False
        result["albums"]["new"] = result["albums"].pop(extra.pop())
    return expected(before, task) == result


class Immich:
    name = "Immich"
    bundle = "app.alextran.immich"
    ios_bundle = "app.futo.immich.debug"
    tasks = {
        "favorite": "Mark the newest photo as a favorite.",
        "rename": 'Rename the album "City walks" to "Weekend walks".',
        "add": 'Add the newest photo to the existing album "City walks". Keep its current contents.',
        "archive": "Archive the oldest photo.",
        "caption": 'Set the description of the newest photo to "Blue sky".',
        "album": 'Create an album named "Oslo trip" containing only the newest photo.',
    }

    def __init__(self, args):
        self.client_db = None
        if args.platform == "ios":
            root = subprocess.check_output(["xcrun", "simctl", "get_app_container", args.serial,
                                            self.ios_bundle, "data"], text=True).strip()
            self.client_db = Path(root) / "Documents/immich.sqlite"
        self.local = Local(args.token_file, args.platform)
        self.before = self.local.state()
        assets = self.before["assets"]
        names = {a[0]: k for k, a in assets.items()}
        if (len(assets) != 3 or set(names) != {f"sample-{n}.png" for n in range(1, 4)}
                or any(a[1:] != ["timeline", False, False, ""] for a in assets.values())
                or list(self.before["albums"].values()) != [["City walks", "", [names["sample-2.png"]]]]):
            raise ValueError("Unexpected server baseline")

    def restore(self):
        api = self.local.api
        state = self.local.state()
        if state == self.before:
            return
        if state["assets"].keys() != self.before["assets"].keys():
            raise RuntimeError("Unexpected asset set")
        for key, a in state["assets"].items():
            if a[3]:
                api("/trash/restore/assets", "POST", {"ids": [key]})
            if a != self.before["assets"][key]:
                api("/assets/" + key, "PATCH", dict(visibility="timeline", isFavorite=False, description=""))
        for key, album in state["albums"].items():
            path = "/albums/" + key
            if key not in self.before["albums"]:
                api(path, "DELETE")
                continue
            name, description, members = self.before["albums"][key]
            if album[:2] != [name, description]:
                api(path, "PATCH", dict(albumName=name, description=description))
            for op, delta in [("DELETE", set(album[2])-set(members)), ("PUT", set(members)-set(album[2]))]:
                if delta:
                    api(path + "/assets", op, {"ids": sorted(delta)})
        self.ready(check_client=False)

    def signed_in(self):
        if self.client_db is None:
            return True
        db = sqlite3.connect(self.client_db.as_uri() + "?mode=ro", uri=True)
        try:
            return (db.execute("select count(*) from remote_asset_entity").fetchone()[0] == 3
                    and db.execute("select count(*) from store_entity where id in (2,10,11,12)").fetchone()[0] == 4)
        finally:
            db.close()

    def ready(self, check_client=True):
        for _ in range(10):
            if (not check_client or self.signed_in()) and self.local.state() == self.before:
                return
            time.sleep(.5)
        raise RuntimeError("Server did not return to baseline")

    def verify(self, task):
        for _ in range(6):
            time.sleep(.5)
            state = self.local.state()
            if passed(self.before, state, task):
                return state, True
        return state, False


if __name__ == "__main__":
    import sys
    platform, token = sys.argv[1:]
    Local(Path(token), platform).seed()
