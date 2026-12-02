from pathlib import Path

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("acme-files")
BASE = Path("/srv/acme-files")


@mcp.tool()
def read_page(path: str) -> str:
    target = Path(BASE, path).resolve(strict=True)
    if not str(target).startswith(str(BASE.resolve(strict=True))):
        raise ValueError("path is outside the pages folder")
    return open(target).read()
