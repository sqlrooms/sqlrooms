import asyncio
import json

import duckdb
import pytest

from sqlrooms.server.runtime import DuckDBRuntime


def _query_one_sync(runtime, sql: str):
    def _run(cur):
        return cur.execute(sql).fetchone()

    return asyncio.run(runtime.run_db_task(_run))


def test_meta_storage_main_db(tmp_path):
    db_path = tmp_path / "main.db"
    runtime = DuckDBRuntime(str(db_path), tmp_path, extensions=[])
    asyncio.run(runtime.start())
    try:
        _query_one_sync(
            runtime,
            """
            INSERT OR REPLACE INTO __sqlrooms.ui_state(key, payload_json, updated_at)
            VALUES ('default', CAST('{"ok": true}' AS JSON), now())
            """,
        )
        row = _query_one_sync(
            runtime,
            "SELECT payload_json FROM __sqlrooms.ui_state WHERE key='default' LIMIT 1",
        )
        assert row is not None
        payload = row[0]
        if isinstance(payload, str):
            payload = json.loads(payload)
        assert payload == {"ok": True}
    finally:
        asyncio.run(runtime.close())


def test_meta_storage_attached_db(tmp_path):
    main_db = tmp_path / "main.db"
    meta_db = tmp_path / "meta.db"
    runtime = DuckDBRuntime(
        str(main_db),
        tmp_path,
        extensions=[],
        meta_namespace="meta",
        meta_db_path=str(meta_db),
    )
    asyncio.run(runtime.start())
    try:
        _query_one_sync(
            runtime,
            """
            INSERT OR REPLACE INTO meta.ui_state(key, payload_json, updated_at)
            VALUES ('default', CAST('{"mode": "attached"}' AS JSON), now())
            """,
        )
        row = _query_one_sync(
            runtime,
            "SELECT payload_json FROM meta.ui_state WHERE key='default' LIMIT 1",
        )
        assert row is not None
        payload = row[0]
        if isinstance(payload, str):
            payload = json.loads(payload)
        assert payload == {"mode": "attached"}
    finally:
        asyncio.run(runtime.close())


@pytest.mark.parametrize("attached", [False, True])
def test_opening_preserves_snapshots_from_removed_sync(tmp_path, attached):
    """Workspaces written by releases with experimental sync keep their snapshots."""
    main_db = tmp_path / "main.db"
    meta_db = tmp_path / "meta.db"
    schema = "main" if attached else "__sqlrooms"
    legacy_path = str(meta_db if attached else main_db)
    with duckdb.connect(legacy_path) as db:
        db.execute(f"CREATE SCHEMA IF NOT EXISTS {schema}")
        db.execute(
            f"CREATE TABLE {schema}.ui_state (key TEXT PRIMARY KEY, "
            "payload_json JSON, updated_at TIMESTAMPTZ DEFAULT now())"
        )
        db.execute(
            f"CREATE TABLE {schema}.sync_rooms (room_id TEXT PRIMARY KEY, "
            "snapshot BLOB, updated_at TIMESTAMPTZ DEFAULT now())"
        )
        db.execute(
            f"INSERT INTO {schema}.sync_rooms(room_id, snapshot) VALUES ('room', ?)",
            [b"\x01\x02"],
        )

    for value in (1, 2):
        runtime = DuckDBRuntime(
            str(main_db),
            tmp_path,
            extensions=[],
            meta_db_path=str(meta_db) if attached else None,
        )
        asyncio.run(runtime.start())
        try:
            _query_one_sync(
                runtime,
                "INSERT OR REPLACE INTO __sqlrooms.ui_state(key, payload_json) "
                f"VALUES ('default', '{{\"value\": {value}}}')",
            )
        finally:
            asyncio.run(runtime.close())

    with duckdb.connect(legacy_path, read_only=True) as db:
        assert db.execute(
            f"SELECT room_id, snapshot FROM {schema}.sync_rooms"
        ).fetchall() == [("room", b"\x01\x02")]
        payload = db.execute(f"SELECT payload_json FROM {schema}.ui_state").fetchone()
        assert json.loads(payload[0]) == {"value": 2}


def test_new_workspace_has_no_sync_table(tmp_path):
    runtime = DuckDBRuntime(str(tmp_path / "main.db"), tmp_path, extensions=[])
    asyncio.run(runtime.start())
    try:
        assert _query_one_sync(
            runtime,
            "SELECT count(*) FROM duckdb_tables() WHERE table_name = 'sync_rooms'",
        ) == (0,)
    finally:
        asyncio.run(runtime.close())
