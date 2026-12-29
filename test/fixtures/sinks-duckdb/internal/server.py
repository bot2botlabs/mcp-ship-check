import duckdb
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")
con = duckdb.connect("data.duckdb")

@mcp.tool()
def count(city: str) -> str:
    sql = "SELECT count(*) FROM t WHERE city = ?"
    return str(con.execute(sql, [city]).fetchone())
