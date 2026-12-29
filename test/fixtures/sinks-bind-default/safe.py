import uvicorn
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")

def serve(bind_to: str = "127.0.0.1"):
    uvicorn.run(mcp.streamable_http_app(), host=bind_to, port=8000)
