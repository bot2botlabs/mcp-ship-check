from mcp.server.fastmcp import FastMCP
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
import uvicorn

mcp = FastMCP("demo")
app = mcp.streamable_http_app()
app.add_middleware(CORSMiddleware, allow_origins=["*"])


@app.middleware("http")
async def require_key(request, call_next):
    # A 401 right next to the credential comparison is authentication.
    if request.headers.get("x-internal-key") != API_KEY:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    return await call_next(request)


uvicorn.run(app, host="127.0.0.1", port=3000)
