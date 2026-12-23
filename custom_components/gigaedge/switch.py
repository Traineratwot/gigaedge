from homeassistant.components.switch import SwitchEntity

from .entity import GigaEdgeEntity, setup_dynamic_entities


class GigaEdgeSwitch(GigaEdgeEntity, SwitchEntity):
    def __init__(self, coordinator, node_id: str, key: str, name: str, field: str, control: str) -> None:
        super().__init__(coordinator, node_id, key, name)
        self._field = field
        self._control = control

    @property
    def is_on(self) -> bool:
        return bool((self.node or {}).get(self._field))

    async def async_turn_on(self, **kwargs) -> None:
        await self.coordinator.api.set_enabled(self.node_id, self._control, True)
        await self.coordinator.async_request_refresh()

    async def async_turn_off(self, **kwargs) -> None:
        await self.coordinator.api.set_enabled(self.node_id, self._control, False)
        await self.coordinator.async_request_refresh()


async def async_setup_entry(hass, entry, async_add_entities) -> None:
    def factory(node_id: str):
        coordinator = hass.data["gigaedge"][entry.entry_id]
        return [
            GigaEdgeSwitch(coordinator, node_id, "microphone_switch", "Микрофон", "microphone", "microphone"),
            GigaEdgeSwitch(coordinator, node_id, "sound_effects", "Звуковые сигналы", "soundEffectsEnabled", "sound-effects"),
        ]

    setup_dynamic_entities(hass, entry, async_add_entities, factory)
