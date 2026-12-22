"""Makes every inverter setting read-only, for settings_read_only: true in dongle.yaml.

The controls stay in Home Assistant under the same names and entity ids, but an edit is
never written to the inverter: it's logged, and the control snaps back to the real value
(settings_read_only.h has how).

This works on the validated config, before any code is generated, so it covers every entity
in every model's YAML, and any added later, without them having to know about it:

- number, select and switch entities on a modbus_controller: their write_lambda is
  replaced (or added, where the default write was used), so none of them can write.
- datetime entities that call the write_holding script: their set_action is replaced.
- buttons that call it (restart, reset to defaults): hidden from Home Assistant, since a
  button has no value to snap back.

It also defines USE_SETTINGS_READ_ONLY, which limits write_holding itself (common/core.yaml)
to the inverter's clock.  Setting the clock is the one write that stays.
"""

import esphome.codegen as cg
import esphome.config_validation as cv
from esphome.const import (
    CONF_ID,
    CONF_INTERNAL,
    CONF_LAMBDA,
    CONF_ON_PRESS,
    CONF_PLATFORM,
    CONF_THEN,
)
from esphome.core import Lambda
import esphome.final_validate as fv
from esphome.types import ConfigType

DEPENDENCIES = ["api"]

CONF_SET_ACTION = "set_action"
CONF_WRITE_LAMBDA = "write_lambda"
MODBUS_CONTROLLER = "modbus_controller"
WRITE_SCRIPT = "write_holding"

settings_read_only_ns = cg.esphome_ns.namespace("settings_read_only")
SettingsReadOnly = settings_read_only_ns.class_("SettingsReadOnly", cg.Component)

CONFIG_SCHEMA = cv.Schema({cv.GenerateID(): cv.declare_id(SettingsReadOnly)}).extend(
    cv.COMPONENT_SCHEMA
)


def _calls_write_script(value) -> bool:
    """Whether an automation has a lambda or action that uses the write_holding script."""
    if isinstance(value, Lambda):
        return WRITE_SCRIPT in value.value
    if isinstance(value, dict):
        return any(_calls_write_script(v) for v in value.values())
    if isinstance(value, list):
        return any(_calls_write_script(v) for v in value)
    return str(value) == WRITE_SCRIPT


def _reject_with(automation_config: ConfigType, code: str) -> None:
    """Replace an automation's actions with one lambda, reusing its first lambda action."""
    action = next((a for a in automation_config[CONF_THEN] if CONF_LAMBDA in a), None)
    if action is None:
        raise cv.Invalid(
            "settings_read_only can't block this set_action: it has no lambda to replace"
        )
    action[CONF_LAMBDA] = Lambda(code)
    automation_config[CONF_THEN] = [action]


def _final_validate(config: ConfigType) -> ConfigType:
    full_config = fv.full_config.get()

    for domain in ("number", "select", "switch"):
        for entity in full_config.get(domain, []):
            if entity[CONF_PLATFORM] == MODBUS_CONTROLLER:
                entity[CONF_WRITE_LAMBDA] = Lambda(
                    "settings_read_only::reject(item, x);\nreturn {};"
                )

    for entity in full_config.get("datetime", []):
        if _calls_write_script(entity.get(CONF_SET_ACTION)):
            _reject_with(
                entity[CONF_SET_ACTION],
                f"settings_read_only::reject(id({entity[CONF_ID]}), x);",
            )

    for entity in full_config.get("button", []):
        if _calls_write_script(entity.get(CONF_ON_PRESS)):
            entity[CONF_INTERNAL] = True

    # An output has no value to snap back, and none of our YAML has one.
    for entity in full_config.get("output", []):
        if entity[CONF_PLATFORM] == MODBUS_CONTROLLER:
            raise cv.Invalid(
                f"output '{entity[CONF_ID]}' writes to the inverter, which "
                "settings_read_only doesn't allow"
            )
    return config


FINAL_VALIDATE_SCHEMA = _final_validate


async def to_code(config: ConfigType) -> None:
    cg.add_define("USE_SETTINGS_READ_ONLY")
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)
