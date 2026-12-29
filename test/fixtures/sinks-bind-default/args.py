import argparse, uvicorn
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")
p = argparse.ArgumentParser()
p.add_argument("--host", default="0.0.0.0")
args = p.parse_args()
uvicorn.run(mcp.streamable_http_app(), host=args.host, port=8000)
