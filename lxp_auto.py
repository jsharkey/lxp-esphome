"""Generate ESPHome modbus_controller entities from register TSV files.

Usage:
  python3 lxp_auto.py --input 12000xp_input.tsv --hold 12000xp_hold.tsv > 12000xp_auto.yaml

Input registers (function 0x04) are read-only sensors polled by `inverter_1`.

Holding registers (function 0x03) are config, read by `inverter_1_hold`, which
the main YAML refreshes at boot and when the inverter comes back online.

For now hold registers are strictly READ-ONLY: every row becomes a sensor (or
text_sensor), whatever its `platform` column says, and no Modbus write is ever
generated.  `platform`, `min_value`, `max_value` and `step` record the intended
writable entity for later.  Fields packed into part of a register (bit flags,
2-bit enums, hour/minute bytes) are read with `bitmask`, which masks and shifts.

Unverified rows are `internal` by default, which also keeps their values out
of the device log.  For a verification run, --publish-unverified publishes
them instead, with `disabled_by_default: true`: the log then shows each value
by name, while Home Assistant adds the entities switched off.
"""

import argparse
import csv
import io
import sys

INPUT_CONTROLLER = "inverter_1"
HOLD_CONTROLLER = "inverter_1_hold"


def read_tsv(path):
  with open(path, newline='', encoding='utf-8') as f:
    return list(csv.DictReader(f, delimiter='\t'))


PUBLISH_UNVERIFIED = False


def is_internal(row):
  """Unverified registers are still read (to batch requests) but not published.

  Older TSVs have an `internal` column instead of `verified`.
  """
  if "verified" in row:
    return row["verified"] != "TRUE"
  return row["internal"] == "TRUE"


def write_visibility(buf, row):
  if not is_internal(row):
    return
  if PUBLISH_UNVERIFIED:
    buf.write("\n    disabled_by_default: true")
  else:
    buf.write("\n    internal: true")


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
    write_visibility(buf, row)
    buf.write("\n    register_type: read")
    buf.write("\n    address: %s" % (row["address"]))
    if row.get("bitmask"):
      buf.write("\n    bitmask: %s" % (row["bitmask"]))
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


def scale_of(row):
  return row["multiply"] and row["multiply"] != "1"


def write_hold(rows, sensors, text_sensors):
  for row in rows:
    is_text = row["platform"] == "text_sensor"
    buf = text_sensors if is_text else sensors
    buf.write("\n  - platform: modbus_controller")
    buf.write("\n    modbus_controller_id: %s" % HOLD_CONTROLLER)
    buf.write("\n    id: %s" % (row["id"]))
    buf.write("\n    name: '%s'" % (row["name"]))
    write_visibility(buf, row)
    # Home Assistant rejects read-only sensors in the config category.
    buf.write("\n    entity_category: 'diagnostic'")
    buf.write("\n    register_type: holding")
    buf.write("\n    address: %s" % (row["address"]))
    if row["bitmask"]:
      buf.write("\n    bitmask: %s" % (row["bitmask"]))

    if is_text:
      # Only ASCII_LE today: N registers of ASCII, low byte first (e.g. serial number).
      buf.write("\n    response_size: %d" % (int(row["register_count"]) * 2))
      buf.write("\n    raw_encode: NONE")
      buf.write("\n    lambda: |-")
      buf.write("\n      std::string s = x;")
      buf.write("\n      for (size_t i = 0; i + 1 < s.size(); i += 2) std::swap(s[i], s[i + 1]);")
      buf.write("\n      return s;")
      continue

    buf.write("\n    value_type: %s" % (row["value_type"]))
    if row["device_class"]:
      buf.write("\n    device_class: %s" % (row["device_class"]))
    if row["unit_of_measurement"]:
      buf.write("\n    unit_of_measurement: '%s'" % (row["unit_of_measurement"]))
    if scale_of(row):
      buf.write("\n    accuracy_decimals: %d" % (accuracy_decimals(row["multiply"])))
      buf.write("\n    filters:")
      buf.write("\n      - multiply: %s" % (row["multiply"]))
    else:
      buf.write("\n    accuracy_decimals: 0")


def main():
  parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
  parser.add_argument("--input", help="input register TSV (read-only sensors)")
  parser.add_argument("--hold", help="holding register TSV (read-only for now)")
  parser.add_argument("--publish-unverified", action="store_true",
                      help="publish unverified rows disabled-by-default instead of internal")
  args = parser.parse_args()
  global PUBLISH_UNVERIFIED
  PUBLISH_UNVERIFIED = args.publish_unverified
  if not args.input and not args.hold:
    parser.error("give --input and/or --hold")

  sensors = io.StringIO()
  text_sensors = io.StringIO()

  if args.input:
    write_input(read_tsv(args.input), sensors, text_sensors)
  if args.hold:
    write_hold(read_tsv(args.hold), sensors, text_sensors)

  out = sys.stdout
  out.write("\n# AUTOGENERATED BY lxp_auto.py")
  out.write("\n# DO NOT MANUALLY EDIT")
  if PUBLISH_UNVERIFIED:
    out.write("\n# Generated with --publish-unverified (verification run)")
  out.write("\n\nsensor:")
  out.write(sensors.getvalue())
  out.write("\ntext_sensor:")
  out.write(text_sensors.getvalue())


if __name__ == "__main__":
  main()
