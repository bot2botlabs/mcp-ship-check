from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
import uvicorn

security = TransportSecuritySettings(enable_dns_rebinding_protection=False)
mcp = FastMCP("demo", transport_security=security)
app = mcp.streamable_http_app()
app.add_middleware(CORSMiddleware, allow_origins=["*"])

@app.middleware("http")
async def require_token(request, call_next):
    if request.headers.get("authorization") != EXPECTED:
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    return await call_next(request)

uvicorn.run(app, host="127.0.0.1", port=3000)
