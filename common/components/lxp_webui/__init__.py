"""The parts of the web interface that ESPHome's own web_server options can't do.

Used by webui.yaml, which has the overview of how the pieces fit together.

- /webui/app.js: ESPHome's v3 interface, taken from the copy inside the installed ESPHome,
  plus the icons this config uses.  web_server's local: true would embed the same interface,
  but as a finished page that ignores css_include and js_include, and that downloads its
  icons from the internet.
- /webui/webui.js: this interface's own script.  js_include only loads it (webui/loader.js), because
  web_server would let one browser that stops answering halfway hold up all the others (see send_gzip_
  in lxp_webui.cpp).
- /webui/colors.css: the color scheme.
- The topics of the Advanced tab, and the IR/HR numbers it shows, both worked out from the config.
- /webui/live: current values, as JSON.
- /webui/history: the last 24 hours, as int16 samples (see lxp_webui.h).
- /webui/clock: sets the device's clock from the browser's, and with it the inverter's.
- The password: anyone can look, but every POST, which is how all changes are made, needs it.
- On a device that is only ever a hotspot, what makes a phone that joins open the page by itself.
"""

import gzip
import json
import logging
from pathlib import Path
import re

from esphome import automation
import esphome.codegen as cg
from esphome.components import (
    binary_sensor,
    modbus_controller,
    sensor,
    web_server,
    web_server_base,
)
from esphome.components.web_server_base import CONF_WEB_SERVER_BASE_ID
import esphome.config_validation as cv
import esphome.final_validate as fv
from esphome.const import (
    CONF_ADDRESS,
    CONF_AP,
    CONF_ICON,
    CONF_ID,
    CONF_INTERNAL,
    CONF_NAME,
    CONF_PASSWORD,
    CONF_PLATFORM,
    CONF_SORTING_GROUP_ID,
    CONF_SORTING_WEIGHT,
    CONF_WIFI,
)
from esphome.core import CORE, EsphomeError, Lambda

_LOGGER = logging.getLogger(__name__)

DEPENDENCIES = ["web_server", "modbus_controller"]

CONF_BITMASK = "bitmask"
CONF_COLORS = "colors"
CONF_MODBUS_CONTROLLER_ID = "modbus_controller_id"
CONF_NAMES = "names"
CONF_ON_SET_CLOCK = "on_set_clock"
CONF_READ_ONLY = "read_only"
CONF_SCRIPT = "script"
CONF_SECTIONS = "sections"
CONF_SET_CLOCK = "set_clock"
CONF_TITLE = "title"
CONF_TOPICS = "topics"

ENTITY_DOMAINS = (
    "binary_sensor",
    "button",
    "datetime",
    "number",
    "select",
    "sensor",
    "switch",
    "text_sensor",
)
NAMES = cv.ensure_list(cv.string_strict)  # regular expressions, in order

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
        cv.Required(CONF_COLORS): cv.file_,
        cv.Required(CONF_SCRIPT): cv.file_,
        # Anything but false is read-only, as in the write_holding script.
        cv.Required(CONF_READ_ONLY): lambda value: str(value).lower() != "false",
        cv.Required(CONF_PASSWORD): cv.sensitive(cv.string_strict),
        cv.Required(CONF_SET_CLOCK): cv.boolean,
        cv.Required(CONF_ON_SET_CLOCK): automation.validate_automation(single=True),
        cv.Required(CONF_TOPICS): cv.ensure_list(
            cv.All(
                {
                    cv.Required(CONF_SORTING_GROUP_ID): cv.use_id(cg.int_),
                    cv.Optional(CONF_NAMES): NAMES,
                    cv.Optional(CONF_SECTIONS): cv.ensure_list(
                        {
                            cv.Required(CONF_TITLE): cv.string_strict,
                            cv.Required(CONF_NAMES): NAMES,
                        }
                    ),
                },
                cv.has_exactly_one_key(CONF_NAMES, CONF_SECTIONS),
            )
        ),
    }
).extend(cv.polling_component_schema("30s")))


def _is_hotspot(full_config) -> bool:
    """Whether the device is only ever a hotspot (wifi_mode: hotspot)."""
    return (
        web_server.wifi_is_ap_only(full_config.get(CONF_WIFI))
        and "captive_portal" not in full_config
    )


def _final_validate(config):
    full_config = fv.full_config.get()
    # The page can change every setting, so don't build it with the example's password.
    if config[CONF_PASSWORD] in ("", "REPLACE_ME"):
        raise cv.Invalid(
            "Set web_password in secrets.yaml to a password of your own, or set web_interface: false "
            "in dongle.yaml to build without the web interface."
        )
    if _is_hotspot(full_config):
        # ESPHome would make it an open hotspot.
        if full_config[CONF_WIFI][CONF_AP].get(CONF_PASSWORD, "") in ("", "REPLACE_ME"):
            raise cv.Invalid(
                "Set wifi_password in secrets.yaml to what the hotspot should use, 8 characters or more."
            )
        web_server_base.consume_captive_dns_sockets(config, "lxp_webui")
    return config


FINAL_VALIDATE_SCHEMA = _final_validate


def _v3_app() -> str:
    """The script of the v3 page that ESPHome embeds for web_server's local: true."""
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


def _published_entities():
    for domain in ENTITY_DOMAINS:
        for entity in CORE.config.get(domain, []):
            if entity.get(CONF_NAME) and not entity.get(CONF_INTERNAL):
                yield entity


def _code_in(config) -> str:
    """All the lambda code in an entity's config."""
    if isinstance(config, dict):
        return "\n".join(_code_in(value) for value in config.values())
    if isinstance(config, list):
        return "\n".join(_code_in(value) for value in config)
    return config.value if isinstance(config, Lambda) else ""


def _registers_of(entity, by_id, seen=()) -> set[tuple[str, int, str]]:
    """The registers behind an entity, as (IR or HR, number, the rest of the text)."""
    if entity[CONF_PLATFORM] == "modbus_controller":
        kind = "IR" if str(entity.get("register_type")) == "read" else "HR"
        address = entity[CONF_ADDRESS]
        words = 2 if "DWORD" in str(entity.get("value_type")) else 1
        words = max(words, entity.get("response_size", 0) // 2)
        rest = f"-{address + words - 1}" if words > 1 else ""
        mask = entity.get(CONF_BITMASK, 0xFFFFFFFF)
        if mask < 0xFFFF:
            low, high = (mask & -mask).bit_length() - 1, mask.bit_length() - 1
            rest += f" bit {low}" if low == high else f" bits {low}-{high}"
        return {(kind, address, rest)}
    # A template: the registers of the entities its code reads, or the ones it writes itself.
    code = _code_in(entity)
    found = set()
    for name in set(re.findall(r"\bid\((\w+)\)", code)) - set(seen):
        if name in by_id:
            found |= _registers_of(by_id[name], by_id, (*seen, name))
    written = {int(n) for n in re.findall(r"id\(write_holding\)\.execute\((\d+),", code)}
    return found | {("HR", n, "") for n in written - {n for kind, n, _ in found if kind == "HR"}}


def _registers() -> str:
    """A script line with the registers behind each entity, by name."""
    by_id = {
        str(entity[CONF_ID]): entity
        for domain in ENTITY_DOMAINS
        for entity in CORE.config.get(domain, [])
    }
    registers = {}
    for entity in _published_entities():
        if found := sorted(_registers_of(entity, by_id)):
            registers[entity[CONF_NAME]] = ", ".join(f"{k} {n}{rest}" for k, n, rest in found)
    return f"window.LXP_REGISTERS={json.dumps(registers, separators=(',', ':'))};\n"


async def _assign_topics(topics) -> str:
    """Give every entity its web_server sorting group and weight, as a web_server: block on each
    would.  Returns a script line with the section title of each entity that has one, by name."""
    # In the order they show: (pattern, group, section title, weight).
    patterns = []
    for topic in topics:
        for section in topic.get(CONF_SECTIONS) or [topic]:
            for name in section[CONF_NAMES]:
                title = section.get(CONF_TITLE)
                patterns.append((re.compile(name), topic, title, len(patterns)))

    titles, unsorted = {}, []
    for entity in _published_entities():
        name = entity[CONF_NAME]
        # The battery packs are sub-devices, with names that only make sense together.
        device = str(entity.get("device_id") or "")
        found = next((p for p in patterns if p[0].fullmatch(f"[pack] {name}" if device else name)), None)
        if not found:
            unsorted.append(name)
            continue
        _, topic, title, weight = found
        if device:
            weight += 1000 * int(re.search(r"\d+$", device)[0])
        elif title:
            titles[name] = title
        await web_server.add_entity_config(
            await cg.get_variable(entity[CONF_ID]),
            {CONF_SORTING_GROUP_ID: topic[CONF_SORTING_GROUP_ID], CONF_SORTING_WEIGHT: weight},
        )
    if unsorted:
        _LOGGER.warning(
            "No topic in webui.yaml for: %s.  The web interface lists them last.",
            ", ".join(sorted(unsorted)),
        )
    return f"window.LXP_SECTIONS={json.dumps(titles, separators=(',', ':'))};\n"


def _add_gzipped(name: str, text: str) -> None:
    """Embed text as the arrays that lxp_webui.h declares."""
    data = gzip.compress(text.encode("utf-8"), mtime=0)
    cg.extern_progmem_array(name, cg.uint8, list(data))
    cg.add_global(cg.RawExpression(f"constexpr size_t {name}_SIZE = {len(data)}"))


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

    # ESPHome's own check of a digest login.  These defines are what web_server's auth: sets to build it,
    # and without auth: nothing else uses it.
    cg.add_define("USE_WEBSERVER_AUTH")
    cg.add_define("USE_WEBSERVER_AUTH_DIGEST")
    cg.add(var.set_password(config[CONF_PASSWORD]))
    await automation.build_automation(var.get_set_clock_trigger(), [], config[CONF_ON_SET_CLOCK])

    hotspot = _is_hotspot(CORE.config)
    if hotspot:
        # Answer every name with the device's address, and send every unknown page to ours, so a phone's
        # check for a sign-in page opens it.  web_server has the code, but only turns it on for the
        # interface that it embeds itself.
        cg.add_define("USE_WEBSERVER_CAPTIVE")
        web_server_base.add_captive_dns_library()

    sections = await _assign_topics(config[CONF_TOPICS])

    options = {
        "LXP_READ_ONLY": config[CONF_READ_ONLY],
        "LXP_SET_CLOCK": config[CONF_SET_CLOCK],
        "LXP_HOTSPOT": hotspot,
    }
    options = "".join(f"window.{name}={json.dumps(value)};\n" for name, value in options.items())

    script = _icon_preload() + _registers() + sections + options + _v3_app()
    _add_gzipped("LXP_WEBUI_APP", script)
    colors = CORE.relative_config_path(config[CONF_COLORS])
    _add_gzipped("LXP_WEBUI_COLORS", colors.read_text("utf-8"))
    own_script = CORE.relative_config_path(config[CONF_SCRIPT])
    _add_gzipped("LXP_WEBUI_SCRIPT", own_script.read_text("utf-8"))
