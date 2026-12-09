import os
import time

import jwt
import pytest

os.environ.setdefault("SERVICE_TOKEN_SECRET", "test-service-secret-that-is-at-least-32-characters")
SECRET = os.environ["SERVICE_TOKEN_SECRET"]


def make_token(**overrides) -> str:
    claims = {"iss": "supplysphere-api", "aud": "supplysphere-services", "sub": "user-1", "scope": "service:call"}
    claims["exp"] = int(time.time()) + 60
    claims.update(overrides)
    return jwt.encode({k: v for k, v in claims.items() if v is not None}, SECRET)


def _client(module: str):
    from importlib import import_module

    from fastapi.testclient import TestClient

    return TestClient(import_module(f"app.{module}").app)


@pytest.fixture
def mrp():
    with _client("mrp_app") as c:
        yield c


@pytest.fixture
def ops():
    with _client("ops_app") as c:
        yield c


@pytest.fixture
def providers():
    with _client("providers_app") as c:
        yield c


@pytest.fixture
def auth():
    return {"Authorization": f"Bearer {make_token()}"}
