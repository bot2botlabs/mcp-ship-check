from pathlib import Path

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("acme-files")
ROOT = Path("/srv/acme-files")


@mcp.tool()
def read_note(path: str) -> str:
    target = (ROOT / path).resolve()
    if not target.is_relative_to(Path(ROOT).resolve()):
        raise ValueError("path is outside the notes folder")
    return open(target).read()
