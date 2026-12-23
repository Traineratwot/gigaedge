import asyncio
from datetime import timedelta

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator

from .api import GigaEdgeApi
from .const import CONF_TOKEN, CONF_URL, DOMAIN, PLATFORMS


class GigaEdgeCoordinator(DataUpdateCoordinator):
    def __init__(self, hass: HomeAssistant, api: GigaEdgeApi) -> None:
        super().__init__(hass, logger=__import__("logging").getLogger(__name__), name=DOMAIN, update_interval=timedelta(seconds=15))
        self.api = api
        self.listener_task = None

    async def _async_update_data(self):
        data = await self.api.state()
        await self._sync_areas(data)
        return data

    async def start(self) -> None:
        async def update(data):
            await self._sync_areas(data)
            self.async_set_updated_data(data)

        self.listener_task = self.hass.async_create_task(self.api.listen(update))

    async def _sync_areas(self, data) -> None:
        registry = dr.async_get(self.hass)
        areas = ar.async_get(self.hass)
        for node in data.get("nodes", []):
            device = registry.async_get_device(identifiers={(DOMAIN, node["nodeId"])})
            area_id = node.get("haAreaId") or None
            if device and area_id and area_id in areas.areas and device.area_id != area_id:
                registry.async_update_device(device.id, area_id=area_id)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    api = GigaEdgeApi(async_get_clientsession(hass), entry.data[CONF_URL], entry.data[CONF_TOKEN])
    coordinator = GigaEdgeCoordinator(hass, api)
    await coordinator.async_config_entry_first_refresh()
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = coordinator
    await coordinator.start()
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        coordinator = hass.data[DOMAIN].pop(entry.entry_id)
        if coordinator.listener_task:
            coordinator.listener_task.cancel()
    return unloaded
