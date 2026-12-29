import duckdb

def connect():
    return duckdb.connect("data.duckdb", read_only=True)
