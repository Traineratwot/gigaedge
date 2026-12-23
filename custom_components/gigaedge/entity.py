from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN


class GigaEdgeEntity(CoordinatorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator, node_id: str, key: str, name: str) -> None:
        super().__init__(coordinator)
        self.node_id = node_id
        self._attr_unique_id = f"gigaedge_{node_id}_{key}"
        self._attr_name = name

    @property
    def node(self):
        return next((node for node in self.coordinator.data.get("nodes", []) if node["nodeId"] == self.node_id), None)

    @property
    def available(self) -> bool:
        return self.node is not None and self.node.get("online", False)

    @property
    def device_info(self) -> DeviceInfo:
        node = self.node or {"name": self.node_id, "roomId": "", "firmware": ""}
        return DeviceInfo(
            identifiers={(DOMAIN, self.node_id)},
            name=node["name"],
            manufacturer="GigaEdge",
            model="RTP/WSS satellite",
            sw_version=node.get("firmware") or None,
            suggested_area=node.get("roomId") or None,
        )


def setup_dynamic_entities(hass, entry, async_add_entities, factory):
    coordinator = hass.data[DOMAIN][entry.entry_id]
    known = set()

    def update():
        new = []
        for node in coordinator.data.get("nodes", []):
            key = (node["nodeId"], factory.__name__)
            if key not in known:
                known.add(key)
                new.extend(factory(node["nodeId"]))
        if new:
            async_add_entities(new)

    update()
    entry.async_on_unload(coordinator.async_add_listener(update))
