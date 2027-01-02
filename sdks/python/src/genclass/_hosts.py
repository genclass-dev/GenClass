# Which hosts get a `traceparent` header on the app's outgoing requests (the `propagate_to` option).
#
# Invariants:
# - By default only private names: a trace id never leaves the app's own network unless the app lists a host.
# - A rule that raises (a pattern of the app's) counts as no match. Nothing here raises.
# - Answers are remembered per host, at most CACHE_MAX hosts.

from __future__ import annotations

import re
import threading
from typing import Any, Callable, Dict, List, Optional, Pattern, Sequence, Union

HostRule = Union[str, "Pattern[str]"]

CACHE_MAX = 500

_IPV4 = re.compile(r"^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$")
_LABEL = re.compile(r"^[a-z0-9_-]+$")
_ULA = re.compile(r"^f[cd][0-9a-f]{0,2}:")


def host_name(host: Any) -> str:
    """A host in lower case without brackets, port or trailing dot; "" for anything that is not text."""
    if not isinstance(host, str):
        return ""
    h = host.strip().lower()[:300]
    if h.startswith("["):
        end = h.find("]")
        return h[1:end] if end > 0 else h[1:]
    # one colon: a port; more: a bare IPv6 address
    colon = h.find(":")
    if colon >= 0 and h.find(":", colon + 1) < 0:
        h = h[:colon]
    return h[:-1] if h.endswith(".") else h


def is_private_host(host: Any) -> bool:
    """
    A name that only resolves inside the app's own network: localhost, the loopback and private IP ranges (127/8,
    10/8, 172.16/12, 192.168/16, ::1, fc00::/7), a single-label name (`redis`, `api`), and names under `.localhost`,
    `.internal`, `.local` and `.svc`.
    """
    h = host_name(host)
    if not h:
        return False
    if h == "localhost" or h.endswith(".localhost"):
        return True
    ip = _IPV4.match(h)
    if ip:
        a, b = int(ip.group(1)), int(ip.group(2))
        return a == 127 or a == 10 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168)
    if ":" in h:
        return h == "::1" or bool(_ULA.match(h))
    if "." not in h:
        return bool(_LABEL.match(h))
    return h.endswith(".internal") or h.endswith(".local") or h.endswith(".svc")


def host_matcher(rules: Optional[Sequence[HostRule]]) -> Callable[[Any], bool]:
    """
    The test for the `propagate_to` option. None: private names only. A list: a host that matches any rule, where a
    rule is an exact name, `*.example.com` for its subdomains, "private" for the default set, or a compiled pattern
    (searched in the host name). An empty list matches nothing.
    """
    listed: Optional[List[HostRule]] = None
    if rules is not None:
        listed = []
        try:
            for rule in list(rules)[:200]:
                if isinstance(rule, str) or (hasattr(rule, "search") and hasattr(rule, "pattern")):
                    listed.append(rule)
        except Exception:
            listed = []

    def test(h: str) -> bool:
        if listed is None:
            return is_private_host(h)
        for rule in listed:
            try:
                if isinstance(rule, str):
                    r = rule.strip().lower()
                    if r == "private":
                        if is_private_host(h):
                            return True
                    elif r.startswith("*."):
                        if h.endswith(r[1:]) and len(h) > len(r) - 1:
                            return True
                    elif host_name(r) == h:
                        return True
                elif rule.search(h):
                    return True
            except Exception:
                continue
        return False

    known: Dict[str, bool] = {}
    # re-entrant: a signal handler may send a request while its thread holds it; each step is one dict operation
    lock = threading.RLock()

    def match(host: Any) -> bool:
        try:
            h = host_name(host)
            if not h:
                return False
            with lock:
                hit = known.get(h)
            if hit is not None:
                return hit
            yes = test(h)
            with lock:
                if len(known) >= CACHE_MAX:
                    known.clear()
                known[h] = yes
            return yes
        except Exception:
            return False

    return match
