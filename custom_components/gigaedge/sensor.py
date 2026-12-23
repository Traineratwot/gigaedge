from homeassistant.components.sensor import SensorEntity
from homeassistant.const import SIGNAL_STRENGTH_DECIBELS_MILLIWATT

from .entity import GigaEdgeEntity, setup_dynamic_entities


class GigaEdgeSession(GigaEdgeEntity, SensorEntity):
    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "session", "Голосовая сессия")

    @property
    def native_value(self):
        return (self.node or {}).get("state")

    @property
    def extra_state_attributes(self):
        session = next((item for item in self.coordinator.data.get("sessions", []) if item.get("nodeId") == self.node_id), None)
        return session or {}


class GigaEdgeRssi(GigaEdgeEntity, SensorEntity):
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS_MILLIWATT

    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "rssi", "Wi-Fi RSSI")

    @property
    def native_value(self):
        return ((self.node or {}).get("telemetry") or {}).get("rssi")


class GigaEdgeFirmware(GigaEdgeEntity, SensorEntity):
    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "firmware", "Прошивка")

    @property
    def native_value(self):
        return (self.node or {}).get("firmware") or None


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    def factory(node_id: str):
        coordinator = hass.data["gigaedge"][entry.entry_id]
        return [GigaEdgeSession(coordinator, node_id), GigaEdgeRssi(coordinator, node_id), GigaEdgeFirmware(coordinator, node_id)]

    setup_dynamic_entities(hass, entry, async_add_entities, factory)
