from types import SimpleNamespace
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.auth import ClerkTokenVerifier, get_current_user, get_token_verifier
from app.config import get_settings
from app.errors import APIError, api_error_handler


AUTHORIZED_PARTY = "https://obsidian-data.example"


def make_verifier(private_key, authorized_parties=(AUTHORIZED_PARTY,)):
    verifier = object.__new__(ClerkTokenVerifier)
    verifier._issuer = "https://clerk.example"
    verifier._authorized_parties = frozenset(authorized_parties)
    verifier._client = SimpleNamespace(
        get_signing_key_from_jwt=lambda _token: SimpleNamespace(key=private_key.public_key())
    )
    return verifier


def encode_token(private_key, issuer: str, authorized_party=AUTHORIZED_PARTY, **claims):
    now = int(time.time())
    payload = {
        "sub": "user-a",
        "iss": issuer,
        "iat": now,
        "exp": now + 300,
        **claims,
    }
    if authorized_party is not None:
        payload["azp"] = authorized_party
    return jwt.encode(
        payload,
        private_key,
        algorithm="RS256",
    )


def test_clerk_verifier_checks_signature_issuer_and_subject():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    verifier = make_verifier(private_key)
    token = encode_token(private_key, verifier._issuer)
    assert verifier.verify(token) == "user-a"

    wrong_issuer = encode_token(private_key, "https://other.example")
    with pytest.raises(APIError) as captured:
        verifier.verify(wrong_issuer)
    assert captured.value.code == "invalid_token"

    expired = encode_token(private_key, verifier._issuer, exp=int(time.time()) - 1)
    with pytest.raises(APIError) as captured:
        verifier.verify(expired)
    assert captured.value.code == "invalid_token"

    other_private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    invalid_signature = encode_token(other_private_key, verifier._issuer)
    with pytest.raises(APIError) as captured:
        verifier.verify(invalid_signature)
    assert captured.value.code == "invalid_token"


@pytest.mark.parametrize("azp", [None, "https://untrusted.example"])
def test_clerk_verifier_rejects_missing_or_unlisted_authorized_party(azp):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    verifier = make_verifier(private_key)

    with pytest.raises(APIError) as captured:
        verifier.verify(encode_token(private_key, verifier._issuer, authorized_party=azp))

    assert captured.value.status_code == 401
    assert captured.value.code == "invalid_token"


def test_clerk_verifier_requires_exact_authorized_parties():
    with pytest.raises(RuntimeError, match="authorized parties"):
        ClerkTokenVerifier("https://clerk.example", "https://clerk.example/jwks", ())

    with pytest.raises(RuntimeError, match="wildcards"):
        ClerkTokenVerifier(
            "https://clerk.example",
            "https://clerk.example/jwks",
            ("https://*.vercel.app",),
        )


def test_settings_include_current_vercel_url_and_explicit_aliases(monkeypatch):
    monkeypatch.setenv(
        "CLERK_AUTHORIZED_PARTIES",
        "https://obsidian-data.example, http://localhost:5173/",
    )
    monkeypatch.setenv("VERCEL_URL", "obsidian-data-current.vercel.app")

    assert get_settings().clerk_authorized_parties == (
        "https://obsidian-data.example",
        "http://localhost:5173",
        "https://obsidian-data-current.vercel.app",
    )


def test_unauthorized_party_returns_json_api_error():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    verifier = make_verifier(private_key)
    api = FastAPI()
    api.add_exception_handler(APIError, api_error_handler)
    api.dependency_overrides[get_token_verifier] = lambda: verifier

    @api.get("/protected")
    def protected(_user: str = Depends(get_current_user)):
        return {"success": True}

    token = encode_token(
        private_key,
        verifier._issuer,
        authorized_party="https://untrusted.example",
    )
    with TestClient(api) as client:
        response = client.get("/protected", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 401
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {
        "success": False,
        "code": "invalid_token",
        "error": "Authentication token has an unauthorized party",
    }
