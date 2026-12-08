from ruamel.yaml import YAML

yaml = YAML()

@mcp.tool()
def load_doc(user_doc: str):
    return yaml.load(user_doc)
