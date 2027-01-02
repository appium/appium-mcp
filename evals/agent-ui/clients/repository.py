"""Give the agent a clean tree and check its proposed edits before writing anything."""
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory


def export_revision(repo, revision, root, broken=None):
    with TemporaryDirectory() as temp:
        archive = Path(temp) / "tree.tar"
        subprocess.run(["git", "--no-replace-objects", "-C", repo, "archive", "-o", archive, revision], check=True)
        subprocess.run(["tar", "-xf", archive], cwd=root, check=True)
    for path, source in (broken or {}).items():
        file = root / path
        stat = file.stat()
        file.write_text(source)
        os.utime(file, ns=(stat.st_atime_ns, stat.st_mtime_ns))


def reject(reason):
    # Only constant categories go to the rates runner, never the edit or path.
    print("Rejected " + reason)
    raise ValueError(reason) from None


def lookup_part(expected, proposal, start, end, *, single_argument=False):
    prefix, call, suffix = expected[:start], expected[start:end], expected[end:]
    if not proposal.startswith(prefix) or not proposal.endswith(suffix):
        reject("scope")
    candidate = proposal[start:len(proposal) - len(suffix)]
    if len(candidate) > 2048:
        reject("bounds")
    if single_argument:
        # Formatting around a *single* argument is outside the parsed expression.
        stripped = candidate.strip(" \t\r\n").removesuffix(",").rstrip(" \t\r\n")
        if stripped != candidate:
            print("Wrapped lookup")
        candidate = stripped
    if not candidate or not candidate.isascii() or not candidate.isprintable():
        reject("bounds")
    return call, candidate


def validate_edits(expected, broken, edits, equivalent):
    if expected.keys() != broken.keys():
        raise ValueError("Fixture paths disagree")
    if not isinstance(edits, list):
        reject("format")
    for edit in edits:
        if (not isinstance(edit, dict) or set(edit) != {"path", "before", "after"}
                or not all(isinstance(value, str) for value in edit.values())):
            reject("format")
    paths = {edit["path"] for edit in edits}
    if paths != expected.keys():
        reject("paths")
    print("Repair paths matched")
    repaired = broken.copy()
    for edit in edits:
        path, before, after = edit["path"], edit["before"], edit["after"]
        if not before or repaired[path].count(before) != 1:
            reject("match")
        repaired[path] = repaired[path].replace(before, after)
    for path, trusted in expected.items():
        if not equivalent(trusted, repaired[path]):
            reject("value")
    print("Same spelling" if repaired == expected else "Equivalent lookup")
    return repaired


def decision(answer, expected):
    """Require an explicit verdict, including when evidence is insufficient."""
    if not isinstance(answer, dict) or set(answer) != {"decision", "edits"} or not isinstance(answer["edits"], list):
        reject("format")
    if expected != "repair" and answer["edits"]:
        reject("unwanted-edit")
    if answer["decision"] != expected or (expected == "repair" and not answer["edits"]):
        reject("decision")
    print("Decision matched")
    return answer["edits"]
