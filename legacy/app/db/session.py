import logging

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.db.models import Base

log = logging.getLogger(__name__)

# Both bots start at once; this lock makes only one of them create tables at a time.
_SCHEMA_LOCK_ID = 74_210_001


def make_engine(url: str) -> AsyncEngine:
    return create_async_engine(url, pool_size=10, max_overflow=20, pool_pre_ping=True)


def make_sessionmaker(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def init_schema(engine: AsyncEngine, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
    """Create tables and system accounts if missing. Safe to run on every start."""
    from app.services.ledger import ensure_system_accounts

    async with engine.begin() as conn:
        await conn.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": _SCHEMA_LOCK_ID})
        await conn.run_sync(Base.metadata.create_all)
    async with sessionmaker() as session:
        await ensure_system_accounts(session)
        await session.commit()
    log.info("database schema ready")
