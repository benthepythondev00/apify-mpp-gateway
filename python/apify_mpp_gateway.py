"""Zero-dependency Python helper for Machine Payments Protocol (MPP) HTTP 402 + Apify."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any


def b64url_encode(data: Any) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else json.dumps(data, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def b64url_decode_json(encoded: str) -> Any:
    pad = "=" * (-len(encoded) % 4)
    raw = base64.urlsafe_b64decode((encoded + pad).encode("ascii")).decode("utf-8")
    return json.loads(raw)


def compute_challenge_id(
    *, realm: str, method: str, intent: str, request_b64: str, expires: str, secret_key: str
) -> str:
    msg = f"{realm}\n{method}\n{intent}\n{request_b64}\n{expires}".encode("utf-8")
    digest = hmac.new(secret_key.encode("utf-8"), msg, hashlib.sha256).digest()
    return "ch_" + base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")[:32]


def parse_www_authenticate(header_value: str) -> list[dict[str, Any]]:
    """Parse one or more IETF `Payment` HTTP authentication challenges."""
    if not header_value:
        return []
    segments = [s for s in re.split(r"(?:^|,\s*)Payment\s+", header_value) if s.strip()]
    parsed: list[dict[str, Any]] = []
    for seg in segments:
        params = dict(re.findall(r'([a-zA-Z0-9_-]+)="([^"]*)"', seg))
        if "id" in params and "method" in params and "request" in params:
            try:
                params["requestDecoded"] = b64url_decode_json(params["request"])
            except Exception:
                params["requestDecoded"] = None
            parsed.append(params)
    return parsed


def build_challenge(
    actor: dict[str, Any],
    *,
    method: str = "tempo",
    realm: str = "apify-mpp-gateway.local",
    secret_key: str = "dev-mpp-secret-change-in-production",
    ttl_seconds: int = 300,
) -> dict[str, Any]:
    expires = (datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)).isoformat().replace("+00:00", "Z")
    if method == "stripe":
        payload = {
            "amount": actor["mppStripeAmount"],
            "currency": "usd",
            "decimals": 2,
            "networkId": "internal",
            "paymentMethodTypes": ["card"],
            "resource": f"/v1/actors/{actor['slug']}/run",
            "actor": actor["fullName"],
            "itemsIncluded": actor["stripeBatchItemsIncluded"],
        }
    else:
        payload = {
            "amount": actor["mppUsdcAmount"],
            "currencySymbol": "USDC",
            "decimals": 6,
            "network": "tempo",
            "resource": f"/v1/actors/{actor['slug']}/run",
            "actor": actor["fullName"],
            "itemsIncluded": actor["defaultItemsIncluded"],
        }
    req_b64 = b64url_encode(payload)
    ch_id = compute_challenge_id(
        realm=realm,
        method=method,
        intent="charge",
        request_b64=req_b64,
        expires=expires,
        secret_key=secret_key,
    )
    return {
        "id": ch_id,
        "realm": realm,
        "method": method,
        "intent": "charge",
        "request": req_b64,
        "requestDecoded": payload,
        "expires": expires,
    }


def format_www_authenticate(challenges: list[dict[str, Any]]) -> str:
    parts = []
    for ch in challenges:
        fields = ", ".join(
            f'{k}="{ch[k]}"' for k in ("id", "realm", "method", "intent", "request", "expires")
        )
        parts.append(f"Payment {fields}")
    return ", ".join(parts)


def load_catalog(path: Path | None = None) -> dict[str, Any]:
    target = path or (Path(__file__).resolve().parent.parent / "catalog.json")
    return json.loads(target.read_text(encoding="utf-8"))
