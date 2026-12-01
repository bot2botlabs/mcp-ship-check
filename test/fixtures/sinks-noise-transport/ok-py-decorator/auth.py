import functools
import hmac
import os

from fastmcp.server.dependencies import get_http_headers

EXPECTED = os.environ["ACME_SEARCH_KEY"]


def require_api_key(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        key = get_http_headers().get("x-api-key", "")
        if not key or not hmac.compare_digest(key, EXPECTED):
            raise PermissionError("missing or invalid API key")
        return fn(*args, **kwargs)

    return wrapper
