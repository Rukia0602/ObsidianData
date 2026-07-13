import os
from dataclasses import dataclass
from pathlib import Path

MAX_UPLOAD_SIZE = 10 * 1024 * 1024
MAX_COMPARE_DATASETS = 6
MAX_COMPARE_POINTS = 500
UPLOAD_EXPIRY_HOURS = 24
ALLOWED_EXTENSIONS = frozenset({".csv", ".xlsx", ".xls"})
RESOURCE_DIR = Path(__file__).resolve().parent / "resources"
SAMPLE_FILE = RESOURCE_DIR / "data.csv"


@dataclass(frozen=True)
class Settings:
    database_url: str
    blob_token: str
    clerk_issuer_url: str
    clerk_jwks_url: str
    clerk_authorized_parties: tuple[str, ...]
    clerk_webhook_secret: str
    cron_secret: str


def _clerk_authorized_parties() -> tuple[str, ...]:
    configured = (
        party.strip().rstrip("/")
        for party in os.getenv("CLERK_AUTHORIZED_PARTIES", "").split(",")
    )
    parties = [party for party in configured if party]
    deployment_host = os.getenv("VERCEL_URL", "").strip().rstrip("/")
    if deployment_host:
        parties.append(f"https://{deployment_host}")
    return tuple(dict.fromkeys(parties))


def get_settings() -> Settings:
    """Read configuration lazily so Vercel can build before resources exist."""
    issuer = os.getenv("CLERK_ISSUER_URL", "").rstrip("/")
    return Settings(
        database_url=os.getenv("DATABASE_URL", ""),
        blob_token=os.getenv("BLOB_READ_WRITE_TOKEN", ""),
        clerk_issuer_url=issuer,
        clerk_jwks_url=os.getenv("CLERK_JWKS_URL", f"{issuer}/.well-known/jwks.json" if issuer else ""),
        clerk_authorized_parties=_clerk_authorized_parties(),
        clerk_webhook_secret=os.getenv("CLERK_WEBHOOK_SIGNING_SECRET", ""),
        cron_secret=os.getenv("CRON_SECRET", ""),
    )


def sqlalchemy_database_url(database_url: str) -> str:
    if database_url.startswith("postgres://"):
        return database_url.replace("postgres://", "postgresql+psycopg://", 1)
    if database_url.startswith("postgresql://"):
        return database_url.replace("postgresql://", "postgresql+psycopg://", 1)
    return database_url
