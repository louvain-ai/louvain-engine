"""Bearer authentication for the sidecars, one module so there is one check.

A private network is not an authentication: whatever shares it can reach a sidecar, so each accepts one shared bearer,
`LOUVAIN_SIDECAR_TOKEN` (the engine's `up` makes one per install). Unset, a sidecar answers anybody, for a local run;
the API's preflight is what refuses a deployment that names a sidecar without one. Each sidecar reads the token through
`token()` here, the ONE read of it. `/healthz` stays open, since a health probe carries no secret. The comparison hashes both sides
first, so a refusal's timing shows neither the value's length nor where it differs.
"""

import hashlib
import hmac
from collections.abc import Mapping
from email.message import Message


def token(environ: Mapping[str, str]) -> str:
    """The bearer: `LOUVAIN_SIDECAR_TOKEN` and nothing else, trimmed.

    ONE NAME. Every other knob is read under either prefix (`setting()`), and for this one that was the hole: compose
    writes an unset `LOUVAIN_SIDECAR_TOKEN` as an empty string, an empty value beat an older name set beside it, and
    the sidecar ran open while the API's preflight, counting the older name, called the deployment authenticated. The
    API now counts this name alone too, so the two cannot disagree; and a token set under ANY other name while this one
    is empty is a refusal to start, never an open sidecar that looks configured.
    """
    value = (environ.get("LOUVAIN_SIDECAR_TOKEN") or "").strip()
    if not value:
        others = sorted(k for k, v in environ.items() if k.endswith("_SIDECAR_TOKEN") and (v or "").strip())
        if others:
            raise SystemExit(
                f"{', '.join(others)} set but LOUVAIN_SIDECAR_TOKEN is not: the sidecar bearer is read under "
                "LOUVAIN_SIDECAR_TOKEN only. Set it to the same value (on the API too)."
            )
    return value


def authorized(headers: Message, token: str) -> bool:
    """True when no token is configured, or the request carries exactly it."""
    if not token:
        return True
    presented = headers.get("authorization") or ""
    expected = f"Bearer {token}"
    return hmac.compare_digest(
        hashlib.sha256(presented.encode()).digest(),
        hashlib.sha256(expected.encode()).digest(),
    )


def describe(token: str) -> str:
    """For the boot line: whether auth is on, never the token."""
    return "auth: bearer" if token else "auth: open"
