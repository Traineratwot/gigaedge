from homeassistant.components.media_player import MediaPlayerEntity, MediaPlayerEntityFeature, MediaPlayerState, MediaType
from homeassistant.core import HomeAssistant

from .entity import GigaEdgeEntity, setup_dynamic_entities


class GigaEdgeSpeaker(GigaEdgeEntity, MediaPlayerEntity):
    _attr_supported_features = (
        MediaPlayerEntityFeature.PLAY_MEDIA
        | MediaPlayerEntityFeature.VOLUME_SET
        | MediaPlayerEntityFeature.VOLUME_MUTE
    )

    def __init__(self, coordinator, node_id: str) -> None:
        super().__init__(coordinator, node_id, "speaker", "Динамик")

    @property
    def state(self):
        if self.node and self.node.get("state") == "speaking":
            return MediaPlayerState.PLAYING
        return MediaPlayerState.IDLE

    @property
    def volume_level(self):
        return (self.node or {}).get("volume", 0)

    @property
    def is_volume_muted(self):
        return (self.node or {}).get("speakerMute", False)

    async def async_set_volume_level(self, volume: float) -> None:
        await self.coordinator.api.set_volume(self.node_id, volume)
        await self.coordinator.async_request_refresh()

    async def async_mute_volume(self, mute: bool) -> None:
        await self.coordinator.api.set_mute(self.node_id, mute)
        await self.coordinator.async_request_refresh()

    async def async_play_media(self, media_type: MediaType, media_id: str, **kwargs) -> None:
        await self.coordinator.api.announce(self.node_id, media_id)


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities) -> None:
    def factory(node_id: str):
        return [GigaEdgeSpeaker(entry.hass.data["gigaedge"][entry.entry_id], node_id)]

    setup_dynamic_entities(hass, entry, async_add_entities, factory)
