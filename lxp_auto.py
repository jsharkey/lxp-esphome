"""Generate ESPHome modbus_controller entities from register TSV files.

Usage:
  python3 lxp_auto.py --input 12000xp_input.tsv --hold 12000xp_hold.tsv > 12000xp_auto.yaml

Input registers (function 0x04) are read-only sensors polled by `inverter_1`.

Holding registers (function 0x03/0x06) are config, polled by `inverter_1_hold`,
which the main YAML refreshes at boot and shortly after each write (via the
`hold_refresh` script) so values clamped by the inverter are reflected back.

Several hold registers pack multiple fields into one 16-bit word (bit flags,
2-bit enums, hour/minute byte pairs).  Writing one field must not clobber its
neighbours, so for each packed register we also emit an internal `H<addr>_raw`
sensor holding the whole word, and writes do a read-modify-write against it.
"""

import argparse
import collections
import csv
import io
import sys

INPUT_CONTROLLER = "inverter_1"
HOLD_CONTROLLER = "inverter_1_hold"
REFRESH_SCRIPT = "hold_refresh"
FULL_MASK = 0xFFFF


def read_tsv(path):
  with open(path, newline='', encoding='utf-8') as f:
    return list(csv.DictReader(f, delimiter='\t'))


def accuracy_decimals(multiply):
  return multiply.count("0")


def write_input(rows, sensors, text_sensors):
  for row in rows:
    if row["value_type"].startswith("RAW"):
      buf = text_sensors
    else:
      buf = sensors

    buf.write("\n  - platform: modbus_controller")
    buf.write("\n    modbus_controller_id: %s" % INPUT_CONTROLLER)
    buf.write("\n    id: %s" % (row["id"]))
    buf.write("\n    name: '%s'" % (row["name"]))
    if row["internal"] == "TRUE":
      buf.write("\n    internal: true")
    buf.write("\n    register_type: read")
    buf.write("\n    address: %s" % (row["address"]))
    if row["value_type"].startswith("RAW"):
      count = 2 if "DWORD" in row["value_type"] else 1
      buf.write("\n    response_size: %d" % (count * 2))
      buf.write("\n    raw_encode: HEXBYTES")
    else:
      buf.write("\n    value_type: %s" % (row["value_type"]))
    if row["state_class"]:
      buf.write("\n    state_class: '%s'" % (row["state_class"]))
    if row["device_class"]:
      buf.write("\n    device_class: %s" % (row["device_class"]))
    if row["unit_of_measurement"]:
      buf.write("\n    unit_of_measurement: '%s'" % (row["unit_of_measurement"]))
    if row["entity_category"]:
      buf.write("\n    entity_category: '%s'" % (row["entity_category"]))
    if row["multiply"] and row["multiply"] != "1":
      buf.write("\n    accuracy_decimals: %d" % (accuracy_decimals(row["multiply"])))
      buf.write("\n    filters:")
      buf.write("\n      - multiply: %s" % (row["multiply"]))
    elif row["unit_of_measurement"] == "°C":
      buf.write("\n    filters:")
      buf.write("\n      - filter_out: 0")


def mask_of(row):
  return int(row["bitmask"], 16) if row["bitmask"] else FULL_MASK


def shift_of(mask):
  return (mask & -mask).bit_length() - 1


def raw_id(address):
  return "H%03d_raw" % int(address)


def scale_of(row):
  """Raw-units-per-engineering-unit, i.e. the inverse of the TSV multiply."""
  if row["multiply"] and row["multiply"] != "1":
    return round(1 / float(row["multiply"]))
  return 1


def write_common(buf, row, register_type=True, bitmask=True):
  buf.write("\n  - platform: modbus_controller")
  buf.write("\n    modbus_controller_id: %s" % HOLD_CONTROLLER)
  buf.write("\n    id: %s" % (row["id"]))
  buf.write("\n    name: '%s'" % (row["name"]))
  if row["internal"] == "TRUE":
    buf.write("\n    internal: true")
  if row["entity_category"]:
    buf.write("\n    entity_category: '%s'" % (row["entity_category"]))
  if register_type:  # select is always holding and rejects the key
    buf.write("\n    register_type: holding")
  buf.write("\n    address: %s" % (row["address"]))
  if bitmask and row["bitmask"]:
    buf.write("\n    bitmask: %s" % (row["bitmask"]))


def write_rmw_lambda(buf, row, field_expr, return_word=False):
  """Emit a write_lambda that merges field_expr into the cached register word.

  With return_word the merged word is returned for the platform to write
  (select's lambda only gets a const item); otherwise the lambda writes it.
  """
  address = int(row["address"])
  mask = mask_of(row)
  shift = shift_of(mask)
  raw = raw_id(address)
  buf.write("\n    write_lambda: |-")
  buf.write("\n      if (std::isnan(id(%s).state)) {" % raw)
  buf.write("\n        ESP_LOGW(\"lxp\", \"Hold register %d not read yet; refusing write\");" % address)
  buf.write("\n        return {};")
  buf.write("\n      }")
  buf.write("\n      uint16_t field = %s;" % field_expr)
  buf.write("\n      uint16_t word = ((uint16_t) id(%s).state & ~0x%04X) | ((field << %d) & 0x%04X);"
            % (raw, mask, shift, mask))
  buf.write("\n      id(%s).publish_state(word);" % raw)
  if not return_word:
    buf.write("\n      item->write_single_register(%d, word);" % address)
  buf.write("\n      id(%s).execute();" % REFRESH_SCRIPT)
  buf.write("\n      return %s;" % ("word" if return_word else "{}"))


def write_hold(rows, sensors, text_sensors, numbers, switches, selects):
  # Registers with any sub-word field need a cached copy of the whole word.
  packed = collections.OrderedDict()
  for row in rows:
    if mask_of(row) != FULL_MASK and row["platform"] in ("number", "switch", "select"):
      packed[int(row["address"])] = True
  for address in packed:
    sensors.write("\n  - platform: modbus_controller")
    sensors.write("\n    modbus_controller_id: %s" % HOLD_CONTROLLER)
    sensors.write("\n    id: %s" % raw_id(address))
    sensors.write("\n    name: 'Hold register %d (raw)'" % address)
    sensors.write("\n    internal: true")
    sensors.write("\n    register_type: holding")
    sensors.write("\n    address: %d" % address)
    sensors.write("\n    value_type: U_WORD")

  for row in rows:
    platform = row["platform"]
    is_packed = mask_of(row) != FULL_MASK
    scale = scale_of(row)

    if platform == "text_sensor":
      # Only ASCII_LE today: N registers of ASCII, low byte first (e.g. serial number).
      buf = text_sensors
      write_common(buf, row)
      buf.write("\n    response_size: %d" % (int(row["register_count"]) * 2))
      buf.write("\n    raw_encode: NONE")
      buf.write("\n    lambda: |-")
      buf.write("\n      std::string s = x;")
      buf.write("\n      for (size_t i = 0; i + 1 < s.size(); i += 2) std::swap(s[i], s[i + 1]);")
      buf.write("\n      return s;")
      continue

    if platform == "sensor":
      buf = sensors
      write_common(buf, row)
      buf.write("\n    value_type: %s" % (row["value_type"]))
      if row["device_class"]:
        buf.write("\n    device_class: %s" % (row["device_class"]))
      if row["unit_of_measurement"]:
        buf.write("\n    unit_of_measurement: '%s'" % (row["unit_of_measurement"]))
      if scale != 1:
        buf.write("\n    accuracy_decimals: %d" % (accuracy_decimals(row["multiply"])))
        buf.write("\n    filters:")
        buf.write("\n      - multiply: %s" % (row["multiply"]))
      continue

    if platform == "number":
      buf = numbers
      write_common(buf, row)
      buf.write("\n    value_type: %s" % (row["value_type"]))
      if row["device_class"]:
        buf.write("\n    device_class: %s" % (row["device_class"]))
      if row["unit_of_measurement"]:
        buf.write("\n    unit_of_measurement: '%s'" % (row["unit_of_measurement"]))
      buf.write("\n    mode: box")
      buf.write("\n    min_value: %s" % (row["min_value"]))
      buf.write("\n    max_value: %s" % (row["max_value"]))
      buf.write("\n    step: %s" % (row["step"] or (row["multiply"] if scale != 1 else "1")))
      if scale != 1:
        buf.write("\n    multiply: %d" % scale)
      if is_packed:
        write_rmw_lambda(buf, row, "(uint16_t) lroundf(%s)" % ("x * %d" % scale if scale != 1 else "x"))
      else:
        buf.write("\n    write_lambda: |-")
        buf.write("\n      id(%s).execute();" % REFRESH_SCRIPT)
        buf.write("\n      return %s;" % ("x * %d" % scale if scale != 1 else "x"))
      continue

    if platform == "switch":
      buf = switches
      write_common(buf, row)
      if is_packed:
        write_rmw_lambda(buf, row, "x ? 1 : 0")
      else:
        buf.write("\n    write_lambda: |-")
        buf.write("\n      id(%s).execute();" % REFRESH_SCRIPT)
        buf.write("\n      return x;")
      continue

    if platform == "select":
      buf = selects
      # select is always holding, and takes no bitmask: packed fields decode in a lambda
      write_common(buf, row, register_type=False, bitmask=False)
      buf.write("\n    value_type: %s" % (row["value_type"]))
      options = [option.split("=", 1) for option in row["options"].split(";")]
      buf.write("\n    optionsmap:")
      for value, label in options:
        buf.write("\n      '%s': %s" % (label, value))
      if is_packed:
        mask = mask_of(row)
        buf.write("\n    lambda: |-")
        buf.write("\n      switch ((x & 0x%04X) >> %d) {" % (mask, shift_of(mask)))
        for value, label in options:
          buf.write("\n        case %s: return std::string(\"%s\");" % (value, label))
        buf.write("\n      }")
        buf.write("\n      return {};")
        write_rmw_lambda(buf, row, "(uint16_t) value", return_word=True)
      else:
        buf.write("\n    write_lambda: |-")
        buf.write("\n      id(%s).execute();" % REFRESH_SCRIPT)
        buf.write("\n      return value;")
      continue

    raise ValueError("unknown platform %r for %s" % (platform, row["id"]))


def main():
  parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
  parser.add_argument("--input", help="input register TSV (read-only sensors)")
  parser.add_argument("--hold", help="holding register TSV (config entities)")
  args = parser.parse_args()
  if not args.input and not args.hold:
    parser.error("give --input and/or --hold")

  sensors = io.StringIO()
  text_sensors = io.StringIO()
  numbers = io.StringIO()
  switches = io.StringIO()
  selects = io.StringIO()

  if args.input:
    write_input(read_tsv(args.input), sensors, text_sensors)
  if args.hold:
    write_hold(read_tsv(args.hold), sensors, text_sensors, numbers, switches, selects)

  out = sys.stdout
  out.write("\n# AUTOGENERATED BY lxp_auto.py")
  out.write("\n# DO NOT MANUALLY EDIT")
  for key, buf in [("sensor", sensors), ("text_sensor", text_sensors),
                   ("number", numbers), ("switch", switches), ("select", selects)]:
    if buf.getvalue() or key in ("sensor", "text_sensor"):
      out.write("\n\n" if key == "sensor" else "\n")
      out.write("%s:" % key)
      out.write(buf.getvalue())


if __name__ == "__main__":
  main()
