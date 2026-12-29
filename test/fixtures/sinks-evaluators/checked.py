import ast
import sympy as sp
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")

@mcp.tool()
def simplify(expression: str) -> str:
    ast.parse(expression, mode="eval")
    return str(sp.sympify(expression))
