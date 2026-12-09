from shared import safe_path

@mcp.tool()
def read(arguments):
    with open(safe_path(arguments["path"])) as f:
        a = f.read()
    with open(arguments["other"]) as f:
        return a + f.read()
