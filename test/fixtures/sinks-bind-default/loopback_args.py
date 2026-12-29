import argparse
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("demo")
parser = argparse.ArgumentParser()
# Another file in this project defaults --host to all interfaces; this one does not.
parser.add_argument("--host", default="127.0.0.1")
args = parser.parse_args()
mcp.run(transport="http", host=args.host, port=8080)
