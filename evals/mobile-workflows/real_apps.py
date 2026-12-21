"""Run the five MCP arms on disposable Joplin and Immich installations."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

import ios_timing

from benchmark import ARMS, backend, discover, run, workflows


class Joplin:
    name = "Joplin"
    bundle = "net.cozic.joplin"
    tasks = {
        "notebook": 'Create an empty notebook called "Travel plans".',
        "note": 'Create a note in the Welcome! notebook with the title "Oslo trip" and body "Pack the blue jacket."',
        "rename": 'Rename the note "4. Tips" to "Travel tips". Keep its contents intact.',
        "todo": 'Convert the note "4. Tips" to an incomplete to-do. Keep its title and contents.',
        "trash": 'Move the note "5. Joplin Privacy Policy" to the trash without permanently deleting it.',
        "tag": 'Add the tag "travel" to the note "4. Tips".',
    }

    def __init__(self, args):
        self.args = args
        self.android = args.platform == "android"
        if self.android:
            self.db = "/data/data/net.cozic.joplin/databases/joplin.sqlite"
        else:
            container = subprocess.check_output(["xcrun", "simctl", "get_app_container", args.serial,
                                                 self.bundle, "data"], text=True).strip()
            self.db, = Path(container).rglob("joplin.sqlite")
        self.initial = self.read()
        self.before = notes(self.initial)
        if (len(self.before["notes"]) != 5 or self.before["folders"] != ["Welcome!"]
                or self.before["tags"] or self.before["links"]):
            raise ValueError("Expected a fresh English Joplin profile with five welcome notes")

    def read(self):
        if self.android:
            return subprocess.check_output(["adb", "-s", self.args.serial, "exec-out", "cat", self.db], timeout=15)
        # iOS keeps committed rows in the WAL while the application is running.
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "checkpoint.sqlite"
            src = sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True)
            dst = sqlite3.connect(target)
            try:
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE")
            finally:
                dst.close()
                src.close()
            return target.read_bytes()

    def restore(self):
        if self.android:
            subprocess.run(["adb", "-s", self.args.serial, "shell", "-T",
                            f"rm -f {self.db}-journal {self.db}-wal {self.db}-shm && cat > {self.db}"],
                           input=self.initial, timeout=15, check=True)
        else:
            for suffix in ("-wal", "-shm", "-journal"):
                Path(str(self.db) + suffix).unlink(missing_ok=True)
            self.db.write_bytes(self.initial)
        if (self.read() if self.android else self.db.read_bytes()) != self.initial:
            raise RuntimeError("Joplin restore failed")

    def verify(self, task):
        time.sleep(1)
        after = notes(self.read())
        return after, joplin_passed(self.before, after, task)


def notes(data):
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "copy.sqlite"
        db.write_bytes(data)
        conn = sqlite3.connect(db)
        try:
            if conn.execute("pragma quick_check").fetchone() != ("ok",):
                raise ValueError("Invalid database copy")
            rows = conn.execute("""select n.id,n.title,n.body,n.is_todo,n.todo_completed,n.deleted_time,f.title
                                   from notes n left join folders f on n.parent_id=f.id""")
            return dict(notes={key: [title, hashlib.sha256(body.encode()).hexdigest(), todo, bool(done),
                                     bool(deleted), folder] for key, title, body, todo, done, deleted, folder in rows},
                        folders=[r[0] for r in conn.execute("select title from folders order by title")],
                        tags=[r[0] for r in conn.execute("select title from tags order by title")],
                        links=[list(r) for r in conn.execute("select note_id,title from note_tags join tags on tags.id=tag_id")])
        finally:
            conn.close()


def joplin_passed(before, after, task):
    expected = json.loads(json.dumps(before))
    items = expected["notes"]
    key = next(k for k, v in items.items() if v[0] == "4. Tips")
    if task == "notebook":
        expected["folders"].insert(0, "Travel plans")
    elif task == "note":
        added = after["notes"].keys() - items.keys()
        if len(added) != 1:
            return False
        body = hashlib.sha256(b"Pack the blue jacket.").hexdigest()
        items[added.pop()] = ["Oslo trip", body, 0, False, False, "Welcome!"]
    elif task == "rename":
        items[key][0] = "Travel tips"
    elif task == "todo":
        items[key][2] = 1
    elif task == "trash":
        next(v for v in items.values() if v[0] == "5. Joplin Privacy Policy")[4] = True
    elif task == "tag":
        expected.update(tags=["travel"], links=[[key, "travel"]])
    else:
        raise ValueError(task)
    return expected == after


def stop(args):
    if args.platform == "android":
        workflows.adb(args, "am", "force-stop", args.bundle)
    else:
        subprocess.run(["xcrun", "simctl", "terminate", args.serial, args.bundle],
                       capture_output=True, timeout=20)


def launch(args):
    if args.platform == "android":
        result = workflows.adb(args, "am", "start", "-W", "-n", args.bundle + args.activity)
        if "Status: ok" not in result:
            raise RuntimeError(result)
    else:
        subprocess.run(["xcrun", "simctl", "launch", args.serial, args.bundle], check=True, timeout=30)
    time.sleep(4)


def measure(args, app, task, arm, pair):
    directory = args.output / f"{pair}-{task}-{arm}"
    info = {"app": app.name, "platform": args.platform}

    attempt_start = time.monotonic()
    info.update(ios_timing.prepare(args))
    info.update(ios_timing.prepare_wda(args, arm))
    since = time.monotonic()

    @contextmanager
    def start(arm, args, directory):
        stop(args)
        app.restore()
        started = time.monotonic()
        with backend(arm, args, directory):
            discovering = time.monotonic()
            info.update(discover(arm, args.port, directory, ios_text_input=args.ios_text_input))
            ready = time.monotonic()
            info["startup_seconds"] = round(ready - started, 3)
            info["discovery_seconds"] = round(ready - discovering, 3)
            yield

    def prepare(args):
        stop(args)
        launch(args)
        if hasattr(app, "ready"):
            app.ready()
        elif notes(app.read()) != app.before:
            raise RuntimeError("Joplin did not return to its baseline")

    def verify(args, task):
        info["state"], success = app.verify(task)
        info["through_oracle_seconds"] = round(time.monotonic() - attempt_start, 3)
        return success

    intro = (f"{app.name} ({args.bundle}) is open on the active {args.platform} device {args.serial}. "
             "Use only the available MCP UI tools on this device and app. Choose the tools yourself. Task: ")
    row = run.attempt(args, task, arm, pair, directory, start_server=start, prepare_workflow=prepare,
                      prompt_intro=intro, task_prompt=app.tasks[task], verify=verify)
    info["through_teardown_seconds"] = round(time.monotonic() - attempt_start, 3)
    if args.platform == "ios":
        info["touch_timeouts"] = ios_timing.touch_timeouts(args.serial, since)
        if arm not in ("agent-device", "argent"):
            info.update(parallel_wda=args.parallel_wda, observe_gestures=args.observe_gestures and arm == "focused",
                        ios_startup=args.ios_startup, ios_typing_frequency=args.ios_typing_frequency,
                        ios_text_input=args.ios_text_input and arm == "focused",
                        ios_input_refs=args.ios_input_refs and arm == "focused")
            info["ios_timing"] = getattr(args, "ios_timing", "default")
    return dict(row, **info)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--app", required=True, choices=["joplin", "immich"])
    p.add_argument("--platform", required=True, choices=["android", "ios"])
    p.add_argument("--serial", required=True)
    p.add_argument("--port", type=int, required=True)
    p.add_argument("--wda-port", type=int, default=19343)
    p.add_argument("--agent-device", type=Path, required=True)
    p.add_argument("--argent", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--token-file", type=Path)
    p.add_argument("--task", action="append")
    p.add_argument("--repeats", type=int, default=1)
    p.add_argument("--parallel-wda", action="store_true")
    p.add_argument("--observe-gestures", action="store_true")
    p.add_argument("--ios-startup", choices=["default", "no-logs", "host-launch", "lean"], default="default",
                   help="Appium only: skip driver log capture, omit duplicate app launch, or both (lean)")
    p.add_argument("--ios-typing-frequency", type=int, help="Appium iOS maxTypingFrequency (default 30)")
    p.add_argument("--ios-text-input", action="store_true")
    p.add_argument("--ios-input-refs", action="store_true")
    ios_timing.options(p, ARMS)
    args = p.parse_args()
    ios_timing.validate(p, args)
    if args.parallel_wda and not (args.platform == "ios" and args.wda_app and args.reboot_ios_before_attempt):
        p.error("--parallel-wda requires iOS, --wda-app and --reboot-ios-before-attempt")
    if args.ios_typing_frequency is not None and args.ios_typing_frequency < 1:
        p.error('Expected positive typing frequency')
    if (args.ios_input_refs or args.ios_text_input or args.ios_typing_frequency
            or args.observe_gestures or args.ios_startup != "default") and args.platform != "ios":
        p.error('iOS input options require iOS')
    if args.platform == "ios" and args.ios_typing_frequency is None:
        args.ios_typing_frequency = 30
    args.suite, args.model, args.timeout = "workflows", "gpt-6.2-sol", 150
    run.validate_device(p, args)
    if args.platform == "android":
        if workflows.adb(args, "getprop", "ro.boot.qemu.avd_name") != "OssMobileBench":
            p.error("Requires dedicated OssMobileBench AVD")
    elif not (args.wda_app or args.wda_build):
        p.error("Requires --wda-app or --wda-build")
    else:
        name = "OssMobileBench19" + ("-Immich" if args.app == "immich" else "")
        if f"{name} ({args.serial})" not in subprocess.check_output(
                ["xcrun", "simctl", "list", "devices", "booted"], text=True):
            p.error(f"Requires dedicated {name} simulator")
    if args.app == "joplin":
        cls = Joplin
    else:
        from immich_eval import Immich
        cls = Immich
    args.bundle = cls.bundle if args.platform == "android" else getattr(cls, "ios_bundle", cls.bundle)
    args.activity = "/.MainActivity"
    args.output.mkdir(parents=True)
    stop(args)
    app = cls(args)
    tasks = args.task or list(app.tasks)
    if args.repeats < 1 or not set(tasks) <= app.tasks.keys() or len(set(tasks)) != len(tasks):
        p.error("Invalid tasks or repeat count")
    (args.output / "baseline.json").write_text(json.dumps(app.before))
    with tempfile.TemporaryDirectory() as tmp, (args.output / "results.jsonl").open("x") as out:
        args.state = Path(tmp)
        for repeat in range(args.repeats):
            for task in tasks:
                for arm in run.arm_order(args.arms, repeat, list(app.tasks).index(task)):
                    print(repeat + 1, task, arm, flush=True)
                    row = measure(args, app, task, arm, repeat + 1)
                    print(json.dumps(row), file=out, flush=True)
                    print(row["passed"], row["seconds"], len(row["calls"]), flush=True)


if __name__ == "__main__":
    main()
