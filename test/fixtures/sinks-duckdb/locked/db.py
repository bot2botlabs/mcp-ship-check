import duckdb

def connect():
    return duckdb.connect("data.duckdb", read_only=True, config={"enable_external_access": "false", "lock_configuration": "true"})
