from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Config(BaseSettings):
    """Values read from the .env file. Business rules live in the admin panel, not here."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    bot_token: str = ""
    admin_ids: str = ""  # comma-separated Telegram numeric IDs
    support_username: str = ""  # without @

    database_url: str = "postgresql+asyncpg://adagency:adagency@postgres:5432/adagency"
    redis_url: str = "redis://redis:6379/0"
    log_level: str = "INFO"

    @property
    def admin_id_set(self) -> set[int]:
        return {int(x) for x in self.admin_ids.replace(" ", "").split(",") if x.strip().isdigit()}


@lru_cache
def get_config() -> Config:
    return Config()
