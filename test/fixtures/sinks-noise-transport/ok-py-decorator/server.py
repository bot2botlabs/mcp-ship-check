from mcp.server.fastmcp import FastMCP

from auth import require_api_key

mcp = FastMCP("acme-search", host="0.0.0.0", port=8000)


@mcp.tool()
@require_api_key
def search(query: str) -> str:
    return run_search(query)


if __name__ == "__main__":
    mcp.run(transport="sse")
