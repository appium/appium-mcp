"""Give the agent a clean tree and check its proposed edits before writing anything."""
import os
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path


def export_revision(repo, revision, root, broken=None):
    with TemporaryDirectory() as temp:
        archive = Path(temp) / "tree.tar"
        subprocess.run(["git", "-C", repo, "archive", "-o", archive, revision], check=True)
        subprocess.run(["tar", "-xf", archive], cwd=root, check=True)
    for path, source in (broken or {}).items():
        file = root / path
        stat = file.stat()
        file.write_text(source)
        os.utime(file, ns=(stat.st_atime_ns, stat.st_mtime_ns))


def validate_edits(original, broken, edits):
    if not isinstance(edits, list):
        raise ValueError("Expected a list of edits")
    paths = {e["path"] for e in edits if isinstance(e, dict) and isinstance(e.get("path"), str)}
    print("Discovery", len(paths & original.keys()), "expected", len(original), "extra", len(paths - original.keys()))
    repaired = broken.copy()
    for edit in edits:
        if not isinstance(edit, dict) or set(edit) != {"path", "before", "after"}:
            raise ValueError("Expected a replacement")
        path, before, after = edit["path"], edit["before"], edit["after"]
        if not all(isinstance(value, str) for value in (path, before, after)) or path not in broken:
            raise ValueError("Invalid edit or unexpected file")
        if not before or repaired[path].count(before) != 1:
            raise ValueError("Expected one source match")
        repaired[path] = repaired[path].replace(before, after)
    if repaired != original:
        print("Unrestored", [path for path in original if repaired[path] != original[path]])
        raise ValueError("Repair must restore upstream exactly")
    return repaired
