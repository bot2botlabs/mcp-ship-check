from mcp.server.fastmcp import FastMCP
import uvicorn

from audit import AuditMiddleware

mcp = FastMCP("acme-reports")
app = mcp.streamable_http_app()
app.add_middleware(AuditMiddleware)
uvicorn.run(app, host="0.0.0.0", port=8000)
