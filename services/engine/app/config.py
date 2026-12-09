"""Settings read once at startup. A missing or weak secret stops the service from starting."""

import os
from dataclasses import dataclass
from functools import lru_cache


@dataclass(frozen=True)
class Settings:
    service_token_secret: str
    log_level: str = "INFO"


@lru_cache
def get_settings() -> Settings:
    value = os.environ.get("SERVICE_TOKEN_SECRET", "")
    if len(value) < 32:
        raise RuntimeError("SERVICE_TOKEN_SECRET must be set and at least 32 characters long")
    return Settings(service_token_secret=value, log_level=os.environ.get("LOG_LEVEL", "INFO").upper())
