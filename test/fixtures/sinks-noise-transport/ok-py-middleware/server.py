from mcp.server.fastmcp import FastMCP
from starlette.middleware.cors import CORSMiddleware
import uvicorn

from auth import BearerTokenMiddleware

mcp = FastMCP("acme-reports")
app = mcp.streamable_http_app()
app.add_middleware(BearerTokenMiddleware)
app.add_middleware(CORSMiddleware, allow_origins=["*"])

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
