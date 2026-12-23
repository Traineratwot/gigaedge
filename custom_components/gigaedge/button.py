from homeassistant.components.button import ButtonEntity

from .entity import GigaEdgeEntity, setup_dynamic_entities


class GigaEdgeRestart(GigaEdgeEntity, ButtonEntity):
    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "restart", "Перезапустить")

    async def async_press(self) -> None:
        await self.coordinator.api.restart(self.node_id)


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    def factory(node_id: str):
        return [GigaEdgeRestart(hass.data["gigaedge"][entry.entry_id], node_id)]

    setup_dynamic_entities(hass, entry, async_add_entities, factory)
