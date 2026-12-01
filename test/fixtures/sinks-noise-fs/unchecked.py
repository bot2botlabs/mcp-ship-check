from pathlib import Path

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("acme-files")
ROOT = Path("/srv/acme-files")


@mcp.tool()
def read_draft(path: str) -> str:
    target = (ROOT / path).resolve()
    return open(target).read()
