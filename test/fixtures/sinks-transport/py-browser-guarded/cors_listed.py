from mcp.server.fastmcp import FastMCP
from starlette.middleware.cors import CORSMiddleware
import uvicorn

mcp = FastMCP("demo")
app = mcp.streamable_http_app()
app.add_middleware(CORSMiddleware, allow_origins=["https://app.example.com"])
uvicorn.run(app, host="127.0.0.1", port=3000)
