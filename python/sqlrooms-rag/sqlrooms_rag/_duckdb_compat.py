"""DuckDB 2.0 compatibility for llama-index-vector-stores-duckdb.

DuckDB 2.0 removed the ``duckdb.typing`` module in favour of ``duckdb.sqltypes``,
which exports the same type constants. The latest llama-index DuckDB vector
store (0.8.0) still imports ``duckdb.typing``, so alias it before that import.
Importing ``sqlrooms_rag`` applies the alias; code that uses ``DuckDBVectorStore``
directly should import ``sqlrooms_rag`` first.
Remove this module once the vector store supports DuckDB 2.0.
"""

import sys

import duckdb

try:
    import duckdb.typing  # noqa: F401
except ModuleNotFoundError:
    sys.modules["duckdb.typing"] = duckdb.sqltypes
