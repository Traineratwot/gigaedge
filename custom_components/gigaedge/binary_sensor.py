from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity

from .entity import GigaEdgeEntity, setup_dynamic_entities


class GigaEdgeOnline(GigaEdgeEntity, BinarySensorEntity):
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "online", "В сети")

    @property
    def available(self) -> bool:
        return self.node is not None

    @property
    def is_on(self) -> bool:
        return bool(self.node and self.node.get("online"))


class GigaEdgeMicrophone(GigaEdgeEntity, BinarySensorEntity):
    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "microphone_activity", "Активность микрофона")

    @property
    def is_on(self) -> bool:
        return bool(self.node and self.node.get("online") and self.node.get("microphone"))


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    def factory(node_id: str):
        coordinator = hass.data["gigaedge"][entry.entry_id]
        return [GigaEdgeOnline(coordinator, node_id), GigaEdgeMicrophone(coordinator, node_id)]

    setup_dynamic_entities(hass, entry, async_add_entities, factory)
