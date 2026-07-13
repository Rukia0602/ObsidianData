from collections.abc import Iterable
from functools import lru_cache
from typing import Annotated, Protocol
from urllib.parse import urlsplit

import jwt
from fastapi import Depends, Header
from jwt import PyJWKClient

from app.config import get_settings
from app.errors import APIError


class TokenVerifier(Protocol):
    def verify(self, token: str) -> str: ...


def _normalize_authorized_party(value: str) -> str:
    party = value.strip().rstrip("/")
    if "*" in party:
        raise RuntimeError("CLERK_AUTHORIZED_PARTIES cannot contain wildcards")
    parsed = urlsplit(party)
    is_origin = (
        parsed.scheme in {"http", "https"}
        and parsed.hostname is not None
        and parsed.username is None
        and parsed.password is None
        and not parsed.path
        and not parsed.query
        and not parsed.fragment
    )
    if not is_origin:
        raise RuntimeError("CLERK_AUTHORIZED_PARTIES must contain exact HTTP(S) origins")
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


class ClerkTokenVerifier:
    def __init__(self, issuer: str, jwks_url: str, authorized_parties: Iterable[str]) -> None:
        if not issuer or not jwks_url:
            raise RuntimeError("CLERK_ISSUER_URL and CLERK_JWKS_URL are required")
        parties = frozenset(_normalize_authorized_party(party) for party in authorized_parties)
        if not parties:
            raise RuntimeError("Clerk authorized parties are required")
        self._issuer = issuer
        self._authorized_parties = parties
        self._client = PyJWKClient(jwks_url, cache_keys=True)

    def verify(self, token: str) -> str:
        try:
            key = self._client.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token,
                key.key,
                algorithms=["RS256"],
                issuer=self._issuer,
                options={"verify_aud": False, "require": ["exp", "iat", "sub", "azp"]},
            )
        except jwt.PyJWTError as exc:
            raise APIError(401, "invalid_token", "Authentication token is invalid") from exc
        authorized_party = claims.get("azp")
        if not isinstance(authorized_party, str) or authorized_party not in self._authorized_parties:
            raise APIError(401, "invalid_token", "Authentication token has an unauthorized party")
        subject = claims.get("sub")
        if not isinstance(subject, str) or not subject:
            raise APIError(401, "invalid_token", "Authentication token has no subject")
        return subject


@lru_cache(maxsize=1)
def get_token_verifier() -> TokenVerifier:
    settings = get_settings()
    return ClerkTokenVerifier(
        settings.clerk_issuer_url,
        settings.clerk_jwks_url,
        settings.clerk_authorized_parties,
    )


def get_current_user(
    authorization: Annotated[str | None, Header()] = None,
    verifier: TokenVerifier = Depends(get_token_verifier),
) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise APIError(401, "authentication_required", "Bearer authentication is required")
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise APIError(401, "authentication_required", "Bearer authentication is required")
    return verifier.verify(token)


CurrentUser = Annotated[str, Depends(get_current_user)]
