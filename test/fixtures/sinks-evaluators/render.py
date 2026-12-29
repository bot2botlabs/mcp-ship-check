from jinja2 import Environment, Template
from mcp.server.fastmcp import FastMCP
mcp = FastMCP("x")
PAGE = "Hello {{ name }}"

@mcp.tool()
def render(template: str, name: str) -> str:
    return Template(template).render(name=name)

@mcp.tool()
def greet(name: str) -> str:
    return Template(PAGE).render(name=name)
