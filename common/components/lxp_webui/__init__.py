"""The parts of the web interface that ESPHome's own web_server options can't do.

Used by common_webui.yaml, which has the overview of how the pieces fit together.

- /webui/app.js: ESPHome's v3 interface, taken from the copy inside the installed ESPHome,
  plus the icons this config uses.  web_server's local: true would embed the same interface,
  but as a finished page that ignores css_include and js_include, and that downloads its
  icons from the internet.
- /webui/live: current values, as JSON.
- /webui/history: the last 24 hours, as int16 samples (see lxp_webui.h).
"""

import gzip
import json
import logging
from pathlib import Path
import re

import esphome.codegen as cg
from esphome.components import binary_sensor, modbus_controller, sensor, web_server_base
from esphome.components.web_server_base import CONF_WEB_SERVER_BASE_ID
import esphome.config_validation as cv
from esphome.const import CONF_ICON, CONF_ID
from esphome.core import CORE, EsphomeError

_LOGGER = logging.getLogger(__name__)

DEPENDENCIES = ["web_server", "modbus_controller"]

CONF_MODBUS_CONTROLLER_ID = "modbus_controller_id"

LxpWebUi = cg.esphome_ns.namespace("lxp_webui").class_("LxpWebUi", cg.PollingComponent)

# Sensors served by /webui/live under these keys.  Leave out what a model doesn't publish:
# webui.js hides whatever is missing.
REQUIRED_SENSORS = (
    "pv_power",
    "pv_today",
    "pv_lifetime",
    "battery_charge_power",
    "battery_discharge_power",
    "battery_charged_today",
    "battery_charged_lifetime",
    "battery_discharged_today",
    "battery_discharged_lifetime",
    "battery_soc",
    "import_power",
    "import_today",
    "import_lifetime",
    "load_power",
    "load_today",
    "load_lifetime",
)
OPTIONAL_SENSORS = (
    "export_power",
    "export_today",
    "export_lifetime",
    "ac_couple_power",
    "generator_power",
)
BINARY_SENSORS = ("fault", "warning", "battery_fault", "battery_warning")

# The charted series, in the order webui.js expects, as signed sums of the sensors above.
# Signs follow the Monitor Center chart: battery + is discharging, grid + is exporting.
SERIES = (
    {"pv_power": 1},
    {"battery_discharge_power": 1, "battery_charge_power": -1},
    {"export_power": 1, "import_power": -1},
    {"load_power": 1},
    {"ac_couple_power": 1, "generator_power": 1},
    {"battery_soc": 1},
)


def _drop_empty(config):
    """Treat an optional sensor set to "" as left out: a package can't leave out a key by model."""
    if isinstance(config, dict):
        return {k: v for k, v in config.items() if k not in OPTIONAL_SENSORS or v != ""}
    return config


CONFIG_SCHEMA = cv.All(_drop_empty, cv.Schema(
    {
        cv.GenerateID(): cv.declare_id(LxpWebUi),
        cv.GenerateID(CONF_WEB_SERVER_BASE_ID): cv.use_id(web_server_base.WebServerBase),
        cv.Required(CONF_MODBUS_CONTROLLER_ID): cv.use_id(modbus_controller.ModbusController),
        **{cv.Required(key): cv.use_id(sensor.Sensor) for key in REQUIRED_SENSORS},
        **{cv.Optional(key): cv.use_id(sensor.Sensor) for key in OPTIONAL_SENSORS},
        **{cv.Required(key): cv.use_id(binary_sensor.BinarySensor) for key in BINARY_SENSORS},
    }
).extend(cv.polling_component_schema("30s")))


def _v3_app() -> str:
    """The script of the v3 page that ESPHome embeds for web_server's local: true."""
    from esphome.components import web_server

    header = Path(web_server.__file__).parent / "server_index_v3.h"
    try:
        array = re.search(r"INDEX_GZ\[\][^{]*\{([^}]*)\}", header.read_text("utf-8"))
        page = gzip.decompress(bytes(int(b, 16) for b in re.findall(r"0x[0-9a-fA-F]+", array[1])))
        return re.search(r"<script type=module[^>]*>(.*)</script>", page.decode("utf-8"), re.S)[1]
    except (OSError, TypeError, ValueError, EOFError) as err:
        raise EsphomeError(
            f"Can't read the v3 web interface from {header}: this ESPHome version stores it "
            "differently, so lxp_webui needs an update.  Set web_interface: false to build without it."
        ) from err


def _icons_in(config) -> set[str]:
    """Every mdi: icon used by an entity."""
    if isinstance(config, dict):
        found = set().union(*(_icons_in(value) for value in config.values()))
        if isinstance(icon := config.get(CONF_ICON), str):
            found.add(icon)
        return found
    if isinstance(config, list):
        return set().union(*(_icons_in(value) for value in config))
    return set()


def _icon_preload() -> str:
    """A script line handing the icon component its icons, so it doesn't download them."""
    data = json.loads((Path(__file__).parent / "icons.json").read_text("utf-8"))
    used = {i.removeprefix("mdi:") for i in _icons_in(CORE.config) if i.startswith("mdi:")}
    if missing := sorted(used - data["icons"].keys()):
        _LOGGER.warning(
            "Not in icons.json, so the web interface needs the internet to show them "
            "(run update_icons.py): %s",
            ", ".join(missing),
        )
    keep = used | set(data["interface"])
    icons = {name: icon for name, icon in data["icons"].items() if name in keep}
    collection = {"prefix": "mdi", "width": 24, "height": 24, "icons": icons}
    return f"window.IconifyPreload={json.dumps(collection, separators=(',', ':'))};\n"


async def to_code(config):
    base = await cg.get_variable(config[CONF_WEB_SERVER_BASE_ID])
    controller = await cg.get_variable(config[CONF_MODBUS_CONTROLLER_ID])
    var = cg.new_Pvariable(config[CONF_ID], base, controller)
    await cg.register_component(var, config)

    for key in REQUIRED_SENSORS + OPTIONAL_SENSORS:
        if key in config:
            cg.add(var.add_value(key, await cg.get_variable(config[key])))
    for key in BINARY_SENSORS:
        cg.add(var.add_flag(key, await cg.get_variable(config[key])))
    for index, terms in enumerate(SERIES):
        for key, sign in terms.items():
            if key in config:
                cg.add(var.add_term(index, await cg.get_variable(config[key]), sign))

    app = gzip.compress((_icon_preload() + _v3_app()).encode("utf-8"), mtime=0)
    cg.extern_progmem_array("LXP_WEBUI_APP", cg.uint8, list(app))
    cg.add_global(cg.RawExpression(f"constexpr size_t LXP_WEBUI_APP_SIZE = {len(app)}"))
