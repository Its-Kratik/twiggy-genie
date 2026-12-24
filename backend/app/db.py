"""Database configuration, engine initialization, and session dependency."""

import os
from collections.abc import Generator
from pathlib import Path

from dotenv import load_dotenv
from sqlmodel import Session, SQLModel, create_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND_DIR / ".env")

DEFAULT_DATABASE_URL = (
    os.getenv("DEFAULT_DATABASE_URL") or "sqlite:///./twiggy.db"
).strip()


def _resolve_database_url() -> str:
    """Resolve DATABASE_URL from env, falling back to local/volume SQLite if unset/placeholder."""
    raw_url = (os.getenv("DATABASE_URL") or "").strip()
    if not raw_url or raw_url == "your_postgres_url_here" or "://" not in raw_url:
        return DEFAULT_DATABASE_URL
    if raw_url.startswith("postgres://"):
        return raw_url.replace("postgres://", "postgresql+psycopg://", 1)
    if raw_url.startswith("postgresql://"):
        return raw_url.replace("postgresql://", "postgresql+psycopg://", 1)
    return raw_url


DATABASE_URL = _resolve_database_url()

_engine_kwargs: dict = {"echo": False}
if DATABASE_URL.startswith("sqlite"):
    if DATABASE_URL.startswith("sqlite:////"):
        sqlite_path = Path(DATABASE_URL.replace("sqlite:///", "", 1))
        sqlite_path.parent.mkdir(parents=True, exist_ok=True)
    _engine_kwargs["connect_args"] = {"check_same_thread": False}
else:
    _engine_kwargs["pool_pre_ping"] = True

engine = create_engine(DATABASE_URL, **_engine_kwargs)


def init_db() -> None:
    """Create all SQLModel tables in the configured database."""
    import app.models  # noqa: F401  Ensure all table models are registered before create_all.

    SQLModel.metadata.create_all(engine)


def get_session() -> Generator[Session, None, None]:
    """Yield a database session for FastAPI dependency injection."""
    with Session(engine) as session:
        yield session
