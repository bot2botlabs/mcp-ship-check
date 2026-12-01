import logging

from starlette.middleware.base import BaseHTTPMiddleware

log = logging.getLogger("audit")


class AuditMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        has_token = bool(request.headers.get("authorization"))
        log.info("call %s token=%s", request.url.path, has_token)
        return await call_next(request)
