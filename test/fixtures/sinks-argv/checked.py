import subprocess
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")

@mcp.tool()
def log(ref: str) -> str:
    if ref.startswith("-"):
        raise ValueError("bad ref")
    return subprocess.run(["git", "log", ref], capture_output=True, text=True).stdout
