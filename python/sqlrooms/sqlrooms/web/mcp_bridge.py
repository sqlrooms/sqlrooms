from __future__ import annotations

import asyncio
import hmac
import time
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from sqlrooms.server.access import AccessDenied

# Keep paired with experimental/mcp/src/protocol.ts for every wire-format change.
MCP_BRIDGE_PROTOCOL_VERSION = 1


class McpBridgeError(RuntimeError):
    def __init__(self, code: str, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


class McpBridgeBroker:
    """Routes bounded RPC calls to the one initialized SQLRooms browser page."""

    def __init__(
        self,
        token: str,
        *,
        security=None,
        request_timeout: float = 30.0,
        lease_timeout: float = 30.0,
    ):
        self._token = token
        self.security = security
        self._page_token = None
        self._request_timeout = request_timeout
        self._lease_timeout = lease_timeout
        self._connection: WebSocket | None = None
        self._page_id: str | None = None
        self._ready = False
        self._last_seen: float | None = None
        self._last_seen_monotonic: float | None = None
        self._last_activity: float | None = None
        self._pending: dict[str, asyncio.Future[Any]] = {}
        self._connection_lock = asyncio.Lock()
        self._send_lock = asyncio.Lock()

    def status(self) -> dict[str, Any]:
        authorized = True
        if self.security:
            try:
                self.security.access.verify(self._page_token, "bridge")
            except AccessDenied:
                authorized = False
        ready = authorized and self._ready and not self._lease_is_stale()
        return {
            "status": "ready" if ready else "waiting",
            "pageId": self._page_id,
            "lastSeen": self._last_seen,
            "recentActivity": bool(
                self._last_activity is not None
                and time.monotonic() - self._last_activity < 1.5
            ),
            "pendingRequests": len(self._pending),
        }

    async def handle_websocket(self, websocket: WebSocket) -> None:
        if self.security:
            result = await self.security.authenticate_socket(
                websocket, "bridge", message_type="bridge.authenticate"
            )
            if result is None:
                return
            token, authenticated = result
        else:
            await websocket.accept()
            try:
                authenticated = await asyncio.wait_for(
                    websocket.receive_json(), timeout=5
                )
            except WebSocketDisconnect:
                return
            except Exception:
                await websocket.close(code=4401, reason="authentication required")
                return

        page_id = (
            authenticated.get("pageId") if isinstance(authenticated, dict) else None
        )
        token = authenticated.get("token") if isinstance(authenticated, dict) else None
        if (
            not isinstance(authenticated, dict)
            or authenticated.get("version") != MCP_BRIDGE_PROTOCOL_VERSION
            or authenticated.get("type") != "bridge.authenticate"
            or not isinstance(page_id, str)
            or not isinstance(token, str)
            or (
                self.security is None
                and not hmac.compare_digest(
                    token.encode("utf-8"), self._token.encode("utf-8")
                )
            )
        ):
            await websocket.close(code=4401, reason="unauthorized")
            return

        async with self._connection_lock:
            if self._connection is not None:
                if self._lease_is_stale():
                    stale_connection = self._connection
                    self._fail_pending(
                        McpBridgeError(
                            "room_not_ready",
                            "The previous SQLRooms page bridge lease expired.",
                            retryable=True,
                        )
                    )
                    try:
                        await stale_connection.close(
                            code=4408, reason="bridge lease expired"
                        )
                    except Exception:
                        pass
                else:
                    await self._send_json(
                        websocket,
                        {
                            "version": MCP_BRIDGE_PROTOCOL_VERSION,
                            "type": "bridge.error",
                            "code": "bridge_lease_held",
                            "message": "Another initialized page owns the MCP bridge lease.",
                        },
                    )
                    await websocket.close(code=4409, reason="bridge lease held")
                    return
            self._connection = websocket
            self._page_id = page_id
            self._page_token = token
            self._ready = False
            self._touch()

        watcher = (
            asyncio.create_task(self.security.watch_socket(websocket, token, "bridge"))
            if self.security
            else None
        )
        try:
            await self._send_json(
                websocket,
                {
                    "version": MCP_BRIDGE_PROTOCOL_VERSION,
                    "type": "bridge.authenticated",
                },
            )
            while True:
                try:
                    payload = await websocket.receive_json()
                except ValueError:
                    # A malformed frame must not tear down an authenticated lease.
                    continue
                if self.security:
                    self.security.access.verify(token, "bridge")
                self._touch()
                if not isinstance(payload, dict):
                    continue
                if payload.get("version") != MCP_BRIDGE_PROTOCOL_VERSION:
                    continue
                if payload.get("pageId") != page_id:
                    continue
                message_type = payload.get("type")
                if message_type == "bridge.ready":
                    self._ready = True
                elif message_type == "bridge.heartbeat":
                    # A healthy authenticated page may resume after its lease
                    # was marked stale by a request made between heartbeats.
                    self._ready = True
                elif message_type == "bridge.gone":
                    return
                elif message_type == "bridge.response":
                    self._resolve_response(payload)
        except (WebSocketDisconnect, AccessDenied):
            pass
        finally:
            if watcher:
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)
            async with self._connection_lock:
                if self._connection is websocket:
                    self._connection = None
                    self._page_id = None
                    self._ready = False
                    self._fail_pending(
                        McpBridgeError(
                            "room_not_ready",
                            "The active SQLRooms page disconnected.",
                            retryable=True,
                        )
                    )

    async def request(
        self,
        method: str,
        params: Any | None = None,
        *,
        timeout: float | None = None,
    ) -> Any:
        connection = self._connection
        if self.status()["status"] != "ready" or connection is None:
            self._ready = False
            raise McpBridgeError(
                "room_not_ready",
                "The SQLRooms page is not ready for MCP calls.",
                retryable=True,
            )

        request_id = uuid.uuid4().hex
        self._last_activity = time.monotonic()
        future = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        try:
            try:
                await self._send_json(
                    connection,
                    {
                        "version": MCP_BRIDGE_PROTOCOL_VERSION,
                        "type": "bridge.request",
                        "requestId": request_id,
                        "method": method,
                        "params": params,
                    },
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                future.cancel()
                if self._connection is connection:
                    self._ready = False
                raise McpBridgeError(
                    "room_not_ready",
                    "The SQLRooms page disconnected before the request was sent.",
                    retryable=True,
                ) from exc
            return await asyncio.wait_for(
                future, timeout=timeout or self._request_timeout
            )
        except asyncio.TimeoutError as exc:
            await self._send_cancel(connection, request_id)
            raise McpBridgeError(
                "bridge_timeout",
                "The SQLRooms page did not reply in time.",
                retryable=True,
            ) from exc
        except asyncio.CancelledError:
            await self._send_cancel(connection, request_id)
            raise
        finally:
            self._pending.pop(request_id, None)

    async def close(self) -> None:
        connection = self._connection
        self._connection = None
        self._page_id = None
        self._ready = False
        self._fail_pending(
            McpBridgeError(
                "room_not_ready", "The MCP bridge is shutting down.", retryable=True
            )
        )
        if connection is not None:
            try:
                await connection.close(code=1001, reason="server shutdown")
            except Exception:
                pass

    def _resolve_response(self, payload: dict[str, Any]) -> None:
        request_id = payload.get("requestId")
        if not isinstance(request_id, str):
            return
        future = self._pending.get(request_id)
        if future is None or future.done():
            return
        if payload.get("ok") is True:
            self._last_activity = time.monotonic()
            future.set_result(payload.get("result"))
            return
        error = payload.get("error")
        if isinstance(error, dict):
            self._last_activity = time.monotonic()
            future.set_exception(
                McpBridgeError(
                    str(error.get("code") or "bridge_error"),
                    str(error.get("message") or "Browser bridge call failed."),
                    retryable=bool(error.get("retryable")),
                )
            )
        else:
            future.set_exception(
                McpBridgeError("bridge_error", "Browser bridge call failed.")
            )

    async def _send_cancel(self, connection: WebSocket, request_id: str) -> None:
        if self._connection is not connection:
            return
        try:
            await self._send_json(
                connection,
                {
                    "version": MCP_BRIDGE_PROTOCOL_VERSION,
                    "type": "request.cancel",
                    "requestId": request_id,
                },
            )
        except Exception:
            pass

    def _fail_pending(self, error: Exception) -> None:
        for future in self._pending.values():
            if not future.done():
                future.set_exception(error)
        self._pending.clear()

    def _touch(self) -> None:
        self._last_seen = time.time()
        self._last_seen_monotonic = time.monotonic()

    def _lease_is_stale(self) -> bool:
        return bool(
            self._last_seen_monotonic is not None
            and time.monotonic() - self._last_seen_monotonic > self._lease_timeout
        )

    async def _send_json(self, connection: WebSocket, payload: Any) -> None:
        async with self._send_lock:
            await connection.send_json(payload)
