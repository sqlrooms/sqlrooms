"""End-to-end embedding preparation against the pinned DuckDB engine."""

from unittest.mock import patch

import duckdb
from llama_index.core.embeddings import MockEmbedding

import sqlrooms_rag.prepare.core as core


def test_prepare_embeddings_writes_portable_storage(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "a.md").write_text(
        "# Title\n\nDuckDB is an in-process SQL OLAP database.\n\n## Sub\n\nMore text.\n"
    )
    output = tmp_path / "out.duckdb"

    with patch.object(
        core,
        "get_embedding_model",
        lambda *args, **kwargs: (MockEmbedding(embed_dim=8), 8),
    ):
        core.prepare_embeddings(str(docs), str(output), embed_dim=8, verbose=False)

    with duckdb.connect(":memory:") as con:
        con.execute(f"ATTACH '{output}' AS out (READ_ONLY)")
        version = con.execute(
            "SELECT tags['storage_version'] FROM duckdb_databases() "
            "WHERE database_name = 'out'"
        ).fetchone()[0]
        chunks = con.execute("SELECT count(*) FROM out.documents").fetchone()[0]
    # DuckDB-Wasm 1.4 in the browser must be able to attach the generated file.
    assert version == "v1.4.0+"
    assert chunks > 0
