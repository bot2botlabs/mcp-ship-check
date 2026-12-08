import yaml
from .model import _ModelSafeLoader, UnsafeModelLoader

@mcp.tool()
def load_model(user_doc: str):
    a = yaml.load(user_doc, Loader=_ModelSafeLoader)
    b = yaml.load(user_doc, Loader=UnsafeModelLoader)
    return a, b
