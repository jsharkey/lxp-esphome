"""The device's side of the web interface's Update page (experimental_firmware_update.yaml).

- /webui/update.js: the page, which checks the maker's file and prepares it.
- /webui/update/data, /check: take the prepared file, 4 KB at a time, into the flash that the device's own next update
  would use, and check it.
- /webui/update/start, /stop, /status: send it to the inverter, from a task of its own.

update_core.h has the protocol and the checks, and needs no ESPHome.
"""

import json

import esphome.codegen as cg
from esphome import automation
from esphome.components import esp32, modbus, sensor, text_sensor, web_server_base
from esphome.components.lxp_webui import LxpWebUi, add_gzipped
from esphome.components.web_server_base import CONF_WEB_SERVER_BASE_ID
import esphome.config_validation as cv
from esphome.const import CONF_ADDRESS, CONF_ID, CONF_MODEL
from esphome.core import CORE

DEPENDENCIES = ["lxp_webui", "modbus", "web_server"]

CONF_ARM_VERSION = "arm_version"
CONF_DSP_VERSION = "dsp_version"
CONF_FIRMWARE_CODE = "firmware_code"
CONF_KNOWN = "known"
CONF_LXP_WEBUI_ID = "lxp_webui_id"
CONF_MODBUS_ID = "modbus_id"
CONF_ON_FINISHED = "on_finished"
CONF_READ_ONLY = "read_only"
CONF_SCRIPT = "script"

lxp_updater_ns = cg.esphome_ns.namespace("lxp_updater")
LxpUpdater = lxp_updater_ns.class_("LxpUpdater", cg.Component)

CONFIG_SCHEMA = cv.All(
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(LxpUpdater),
            cv.GenerateID(CONF_WEB_SERVER_BASE_ID): cv.use_id(web_server_base.WebServerBase),
            cv.GenerateID(CONF_LXP_WEBUI_ID): cv.use_id(LxpWebUi),
            cv.Required(CONF_MODBUS_ID): cv.use_id(modbus.ModbusClient),
            cv.Required(CONF_ADDRESS): cv.int_range(1, 247),
            cv.Required(CONF_MODEL): cv.one_of("12000xp", "6000xp", "18kpv", "xr60", "gridboss"),
            cv.Required(CONF_SCRIPT): cv.string,
            cv.Required(CONF_KNOWN): cv.string,
            # Files can still be checked, but not sent.
            cv.Required(CONF_READ_ONLY): cv.boolean,
            cv.Required(CONF_FIRMWARE_CODE): cv.use_id(text_sensor.TextSensor),
            cv.Required(CONF_ARM_VERSION): cv.use_id(sensor.Sensor),  # HR 9, in its high byte
            cv.Required(CONF_DSP_VERSION): cv.use_id(sensor.Sensor),  # HR 10, in its low byte
            # When the sending is over, one way or another, and ordinary reads go on.
            cv.Required(CONF_ON_FINISHED): automation.validate_automation(single=True),
        }
    ).extend(cv.COMPONENT_SCHEMA),
    cv.only_on_esp32,
)


async def to_code(config):
    var = cg.new_Pvariable(
        config[CONF_ID],
        await cg.get_variable(config[CONF_WEB_SERVER_BASE_ID]),
        await cg.get_variable(config[CONF_LXP_WEBUI_ID]),
        await cg.get_variable(config[CONF_MODBUS_ID]),
        config[CONF_MODEL],
        config[CONF_ADDRESS],
        config[CONF_READ_ONLY],
    )
    await cg.register_component(var, config)
    esp32.include_builtin_idf_component("app_update")
    cg.add(
        var.set_versions(
            await cg.get_variable(config[CONF_FIRMWARE_CODE]),
            await cg.get_variable(config[CONF_ARM_VERSION]),
            await cg.get_variable(config[CONF_DSP_VERSION]),
        )
    )
    await automation.build_automation(var.get_finished_trigger(), [], config[CONF_ON_FINISHED])

    known = json.loads(CORE.relative_config_path(config[CONF_KNOWN]).read_text("utf-8"))
    known = {config[CONF_MODEL]: known[config[CONF_MODEL]]}
    lines = (
        f"globalThis.LXP_MODEL={json.dumps(config[CONF_MODEL])};\n"
        f"globalThis.LXP_FIRMWARE={json.dumps(known, separators=(',', ':'))};\n"
    )
    script = CORE.relative_config_path(config[CONF_SCRIPT]).read_text("utf-8")
    add_gzipped("LXP_UPDATER_SCRIPT", lines + script)
