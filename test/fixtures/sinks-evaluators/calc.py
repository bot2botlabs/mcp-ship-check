import sympy as sp
from sympy.parsing.sympy_parser import parse_expr
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")

@mcp.tool(
    description="simplify",
)
def simplify(expression: str) -> str:
    return str(sp.simplify(parse_expr(expression)))

@mcp.tool()
def solve(eq: str) -> str:
    return str(sp.sympify(eq))

@mcp.tool()
def constant() -> str:
    return str(sp.sympify("x**2 + 1"))
