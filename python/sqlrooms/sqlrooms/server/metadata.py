"""DuckDB metadata storage owned by a runtime instance."""

from typing import Optional


def _quote_ident(ident: str) -> str:
    return '"' + ident.replace('"', '""') + '"'


def _quote_sql_string(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


class MetadataStorage:
    def _meta_table_ref(self, table_name: str) -> str:
        if self.meta_namespace is None:
            raise RuntimeError("Meta storage not initialized")
        return f"{_quote_ident(self.meta_namespace)}.{_quote_ident(table_name)}"

    def _ui_state_table_ref(self) -> str:
        return self._meta_table_ref("ui_state")

    def init_meta_storage(
        self,
        namespace: str,
        attached_db_path: Optional[str] = None,
    ) -> None:
        """Initialize SQLRooms meta persistence (UI state).

        A ``sync_rooms`` table left behind by the removed experimental sync is never
        read, altered or dropped, so its snapshots stay recoverable.

        - If attached_db_path is provided, attach that DuckDB file under the given namespace
          (DuckDB ATTACH alias), and store meta tables in `<namespace>.*`.
        - If attached_db_path is not provided, create a schema within the main DB and store
          meta tables in `<namespace>.*`.
        """
        if self.connection is None:
            raise RuntimeError("Runtime DuckDB connection not initialized")
        if not namespace or not namespace.strip():
            raise ValueError("Meta namespace must be a non-empty string")

        self.meta_namespace = namespace.strip()
        ns_q = _quote_ident(self.meta_namespace)

        if attached_db_path is not None:
            # Note: In DuckDB, the ATTACH alias behaves like a namespace you can qualify with.
            self.connection.execute(
                f"ATTACH {_quote_sql_string(attached_db_path)} AS {ns_q};"
            )
        else:
            # Use a schema within the main database.
            self.connection.execute(f"CREATE SCHEMA IF NOT EXISTS {ns_q};")

        # UI state (single row today, key='default')
        ui_ref = self._ui_state_table_ref()
        self.connection.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {ui_ref} (
                key TEXT PRIMARY KEY,
                payload_json JSON,
                updated_at TIMESTAMPTZ DEFAULT now()
            );
            """
        )
