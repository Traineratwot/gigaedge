import voluptuous as vol
from homeassistant import config_entries
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import GigaEdgeApi
from .const import CONF_TOKEN, CONF_URL, DOMAIN


class GigaEdgeConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            api = GigaEdgeApi(async_get_clientsession(self.hass), user_input[CONF_URL], user_input[CONF_TOKEN])
            try:
                await api.state()
            except Exception:
                errors["base"] = "cannot_connect"
            else:
                await self.async_set_unique_id(user_input[CONF_URL].rstrip("/"))
                self._abort_if_unique_id_configured()
                return self.async_create_entry(title="GigaEdge", data=user_input)
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required(CONF_URL): str, vol.Required(CONF_TOKEN): str}),
            errors=errors,
        )
