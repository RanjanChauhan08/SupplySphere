"""Shared FastAPI plumbing: request ids, structured access logs, one error format, health and metrics."""

import time
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, Histogram, generate_latest

from .errors import ApiError
from .logging import request_id_var

REQUESTS = Histogram("service_request_seconds", "Request duration", ["path", "status"])


def _error(status: int, code: str, message: str, fields: dict | None = None) -> JSONResponse:
    body: dict = {"error": {"code": code, "message": message, "requestId": request_id_var.get()}}
    if fields:
        body["error"]["fields"] = fields
    return JSONResponse(status_code=status, content=body)


def install(app: FastAPI, logger, state: dict) -> None:
    @app.middleware("http")
    async def request_context(request: Request, call_next):
        incoming = request.headers.get("x-request-id", "")
        rid = incoming if 8 <= len(incoming) <= 64 and incoming.replace("-", "").replace("_", "").isalnum() else str(uuid.uuid4())
        token = request_id_var.set(rid)
        started = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        elapsed = time.perf_counter() - started
        response.headers["X-Request-Id"] = rid
        if request.url.path not in ("/health", "/metrics"):
            route = request.scope.get("route")
            REQUESTS.labels(getattr(route, "path", "unmatched"), str(response.status_code)).observe(elapsed)
            request_id_var.set(rid)
            logger.info("request", extra={"path": request.url.path, "status": response.status_code, "durationMs": round(elapsed * 1000, 1)})
        return response

    @app.exception_handler(ApiError)
    async def api_error(_: Request, exc: ApiError):
        return _error(exc.status, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        fields: dict[str, list[str]] = {}
        for err in exc.errors()[:20]:
            key = ".".join(str(p) for p in err["loc"][1:]) or "body"
            fields.setdefault(key, []).append(err["msg"])
        return _error(422, "VALIDATION_ERROR", "The payload is not valid.", fields)

    @app.exception_handler(Exception)
    async def unexpected(_: Request, exc: Exception):
        logger.error(f"unhandled error: {type(exc).__name__}")
        return _error(500, "INTERNAL_ERROR", "Something went wrong.")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/ready")
    def ready():
        if not state.get("ready"):
            return JSONResponse(status_code=503, content={"status": "not_ready"})
        return {"status": "ready", **{k: v for k, v in state.items() if k != "ready"}}

    @app.get("/metrics")
    def metrics():
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
