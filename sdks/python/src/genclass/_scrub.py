# Text the app wrote (an error's message, a log line, a span's name, a statement) cut down before it is queued, with the
# same patterns the collector applies again (telemetry-worker/src/sentry.ts scrub and scrubName), so less leaves the
# process. A best effort: no pattern finds everything.
#
# Taken out: addresses (with a scheme, or a host with a path), query strings, what a secret-named setting is set to,
# signed tokens (JWTs), e-mail addresses, and the user's name in a home directory's path.
#
# Invariants:
# - Every repeat in these patterns has a limit and the text is at most TEXT_MAX characters, so the time is bounded.
# - A pattern is skipped when a character it needs is not in the text, which is most of the time for most of them.
# - The patterns are applied until a pass changes nothing, at most PASSES passes; never raises (the text is returned
#   cut to "" when a pattern fails).

from __future__ import annotations

import re
from typing import Any, Callable

TEXT_MAX = 2000
PASSES = 6

_SECRET_WORD = (
    r"(?:password|passwd|pwd|secret|token|apikey|(?:api|private|access|signing|encryption|master|license)[_-]?key"
    r"|authorization|signature|credentials?|cookie|session[_-]?id)"
)
_SECRET = re.compile(
    r"((?:(?<![a-z0-9_-])[a-z0-9_-]{0,40}|(?<=[_-]))" + _SECRET_WORD + r"(?:[_-]?[a-z0-9]{1,12}){0,2})"
    r"([\"'`]?\s{0,3}[=:]\s{0,3}[\"'`]?)(?:(?:bearer|basic)\s{1,3})?[^\s'\"`<>&,;]{1,2000}",
    re.IGNORECASE,
)
_JWT = re.compile(r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,2000}(?:\.[A-Za-z0-9_-]{0,2000})?")
_HOME_WINDOWS = re.compile(
    r"(?<![a-z0-9._~\\/-])(?:[a-z]:[\\/]{1,4}|(?:\\{2,4}[^\\/\s'\"`<>:|*?]{1,64})?\\{1,4})(?:users|home|documents and settings)"
    r"[\\/]{1,4}(?:[^\\/'\"`<>:|*?]{1,64}(?=[\\/'\"`])|[^\\/\s'\"`<>:|*?]{1,64})",
    re.IGNORECASE,
)
_SEP = r"(?:\\?/){1,4}"
_HOME = re.compile(
    r"(?<![A-Za-z0-9._~\\/-])" + _SEP + r"(?:(?:mnt" + _SEP + r"[a-z]|Volumes" + _SEP + r"[^\\/\s'\"`<>:]{1,64}|var|usr|export|data|System"
    + _SEP + r"Volumes" + _SEP + r"Data)" + _SEP + r")?(?:Users|home)" + _SEP + r"[^\\/\s'\"`<>:]{1,64}"
)
_URL_SCHEME = re.compile(r"(?:[a-z][a-z0-9+.-]{0,30}://|(?:blob|data):[a-z])[^\s'\"`<>]{0,2000}", re.IGNORECASE)
_HOST_PATH = re.compile(
    r"(?<![a-z0-9@._/\\-])(?:[a-z0-9-]{1,63}\.){1,8}"
    r"(?!(?:js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|php|java|kt|cs|cpp|hpp|swift|vue|svelte|json|html?|css|md|txt|log|ya?ml|xml|sh|db|sql|so|dll|exe|map|lock)/)"
    r"[a-z]{2,24}/[^\s'\"`<>]{0,2000}",
    re.IGNORECASE,
)
_QUERY = re.compile(r"\?[^\s'\"`<>?=]{1,100}=[^\s'\"`<>]{0,2000}")
_EMAIL = re.compile(r"[^\s'\"`<>()@,;:=&?/\\%]{1,64}(?:@|%40)(?![0-9]{1,6}\.[0-9]{1,6}\.[0-9])[^\s'\"`<>()@,;:=&?/\\%]{1,255}\.[a-z]{2,24}", re.IGNORECASE)


def _settle(once: Callable[[str], str], value: Any) -> str:
    try:
        s = value if isinstance(value, str) else str(value)
        s = s[:TEXT_MAX]
        for _ in range(PASSES):
            nxt = once(s)
            if nxt == s:
                break
            s = nxt
        return s
    except Exception:
        return ""


def _name_once(s: str) -> str:
    if ":" in s:
        s = _URL_SCHEME.sub("<url>", s)
    return _homes(s)


def _homes(s: str) -> str:
    if "\\" in s or ":" in s:
        s = _HOME_WINDOWS.sub("~", s)
    return _HOME.sub("~", s) if "/" in s else s


def _text_once(s: str) -> str:
    if ":" in s:
        s = _URL_SCHEME.sub("<url>", s)
    if "/" in s:
        s = _HOST_PATH.sub("<url>", s)
    if "?" in s:
        s = _QUERY.sub("?<query>", s)
    if "=" in s or ":" in s:
        s = _SECRET.sub(lambda m: m.group(1) + m.group(2) + "[redacted]", s)
    if "eyJ" in s:
        s = _JWT.sub("[redacted]", s)
    if "@" in s or "%40" in s:
        s = _EMAIL.sub("<email>", s)
    return _homes(s)


def scrub(value: Any) -> str:
    """Text as it may leave the process: addresses, query strings, secrets, tokens, e-mail addresses and home names out."""
    return _settle(_text_once, value)


def scrub_name(value: Any) -> str:
    """A name (a type, a function): only addresses and the name in a home directory's path out."""
    return _settle(_name_once, value)
