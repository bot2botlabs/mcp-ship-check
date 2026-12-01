# Recall test-case: technique reproduction of the "Host header as proof of locality" class
# (reported 2026-11 against a Python MCP server). NOT any vendor's code. The middleware
# reads the hostname from the request URL, which comes from the caller's Host header, and
# the server listens on every interface. A remote caller sends "Host: localhost" and passes.
from mcp.server.fastmcp import FastMCP
from starlette.responses import JSONResponse
import uvicorn

mcp = FastMCP("demo")
app = mcp.streamable_http_app()


@app.middleware("http")
async def local_only(request, call_next):
    if request.url.hostname not in ("localhost", "127.0.0.1"):
        return JSONResponse({"error": "forbidden"}, status_code=403)
    return await call_next(request)


uvicorn.run(app, host="0.0.0.0", port=8888)
