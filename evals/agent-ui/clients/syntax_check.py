"""Parse untrusted statements outside the driver process. Only fixed outcomes leave the parser."""
import base64
import itertools
import json
import os
from pathlib import Path
import re
import subprocess

from repository import reject


def check_syntax(language, expected, proposal):
    if not isinstance(proposal, str) or not proposal.isascii() or len(proposal) > 2048:
        reject("bounds")
    # Escaped controls can survive host-language parsing. The XPath lexer stops at NUL.
    if language == "xpath" and not proposal.isprintable():
        reject("bounds")
    command, file = {
        "xpath": ("node", "check-xpath.mjs"),
        "ruby": (os.environ.get("RUBY", "ruby"), "check_lookup.rb"),
        "wdio": ("node", "check-statements.mjs"),
        "java": ("java", "CheckStatements.java"),
    }[language]
    if language == "java":
        choices = java_variants(expected)
        data = "\n".join(base64.b64encode(code.encode()).decode() for code in [proposal, *choices])
    else:
        data = json.dumps([expected, proposal])
    result = subprocess.run(
        [command, Path(__file__).with_name(file)], input=data, text=True, capture_output=True, timeout=20,
    )
    if result.returncode:
        if result.stdout in {"syntax", "scope", "receiver", "strategy", "dynamic", "value", "lookup"}:
            reject(result.stdout)
        raise RuntimeError(f"{language} parser failed")
    if language == "java":
        return choices[int(result.stdout)]
    if language == "ruby" and result.stdout:
        check_syntax("xpath", *json.loads(result.stdout))


def java_variants(expected):
    # Only trusted complete resource IDs can be looked up through either strategy.

    def variants(line):
        direct = re.sub(r"""By\.xpath\("//\*\[@resource-id='([a-z0-9_.]+:id/[a-z0-9_]+)'\]"\)""", r'By.id("\1")', line)
        return [line, direct] if line != direct else [line]

    return ["\n".join(lines) for lines in itertools.product(*map(variants, expected.splitlines()))]
