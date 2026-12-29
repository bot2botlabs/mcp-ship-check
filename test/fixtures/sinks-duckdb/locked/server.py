import duckdb
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")
from .db import connect

def limit(q):
    return q

@mcp.tool()
def query_sql(query: str) -> str:
    safe_query = limit(query)
    return str(connect().execute(safe_query).fetchall())
