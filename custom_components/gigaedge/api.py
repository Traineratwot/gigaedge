import asyncio
import json
from typing import Any, Awaitable, Callable

import aiohttp


class GigaEdgeApi:
    def __init__(self, session: aiohttp.ClientSession, url: str, token: str) -> None:
        self._session = session
        self._url = url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}"}

    async def state(self) -> dict[str, Any]:
        async with self._session.get(
            f"{self._url}/api/integration/state", headers=self._headers, timeout=aiohttp.ClientTimeout(total=15)
        ) as response:
            response.raise_for_status()
            return await response.json()

    async def set_enabled(self, node_id: str, control: str, enabled: bool) -> None:
        await self._post(f"nodes/{node_id}/{control}", {"enabled": enabled})

    async def set_volume(self, node_id: str, volume: float) -> None:
        await self._post(f"nodes/{node_id}/volume", {"volume": volume})

    async def set_mute(self, node_id: str, muted: bool) -> None:
        await self._post(f"nodes/{node_id}/mute", {"muted": muted})

    async def restart(self, node_id: str) -> None:
        await self._post(f"nodes/{node_id}/restart", {})

    async def announce(self, node_id: str, media_url: str) -> None:
        await self._post(f"nodes/{node_id}/announce", {"media_url": media_url})

    async def listen(self, callback: Callable[[dict[str, Any]], Awaitable[None]]) -> None:
        while True:
            try:
                async with self._session.get(
                    f"{self._url}/api/integration/events", headers=self._headers, timeout=aiohttp.ClientTimeout(total=None)
                ) as response:
                    response.raise_for_status()
                    data = ""
                    async for raw in response.content:
                        line = raw.decode("utf-8").strip()
                        if line.startswith("data:"):
                            data += line[5:].strip()
                        elif not line and data:
                            await callback(json.loads(data))
                            data = ""
            except (aiohttp.ClientError, asyncio.TimeoutError, json.JSONDecodeError):
                pass
            await asyncio.sleep(3)

    async def _post(self, path: str, payload: dict[str, Any]) -> None:
        async with self._session.post(
            f"{self._url}/api/integration/{path}", headers=self._headers, json=payload, timeout=aiohttp.ClientTimeout(total=75)
        ) as response:
            response.raise_for_status()
