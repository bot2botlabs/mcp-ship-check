import hmac
import os

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

EXPECTED = os.environ["ACME_REPORTS_KEY"]


class BearerTokenMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        header = request.headers.get("authorization", "")
        if not header.startswith("Bearer ") or not hmac.compare_digest(header[7:], EXPECTED):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        return await call_next(request)
