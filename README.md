This is a collection of ESPHome examples that connect to the RS485 Modbus connection of these popular solar hybrid inverters:

* EG4 18kPV-12LV
* EG4 6000XP
* EG4 12000XP
* LuxPower LXP-LB-EU 12K

The EG4 12000XP and 18kPV configs are written by hand from the lxp-firmware analysis (see below).  The rules for how registers become entities are in [MAPPING.md](MAPPING.md).  `lxp_auto.py` can still generate sensor code for other models from a per-model TSV file.

## Usage

The most user-friendly way to get started is using M5Stack ATOM and TAIL485 modules:

* [M5Stack ATOM](https://docs.m5stack.com/en/core/ATOM%20Lite)
* [M5Stack TAIL485](https://docs.m5stack.com/en/atom/tail485)

You can build and flash in the normal way:

> ```
> esphome run 12000xp.yaml
> ```

Then to connect to the inverter:

1. Connect 12V/GND from the TAIL485 to 12V/GND quick-connectors on the inverter.
1. Connect A/B from the TAIL485 to the inverter:
    * If your inverter has RS485 quick-connectors, you can connect directly to them.
    * Otherwise, find the 4-pin connector that routes out to the external HDMI dongle port, keeping track of the black and white wires.  Connect those black/white pins to A/B on the TAIL485.

## Advanced Usage

### EG4 12000XP

`12000xp.yaml` is written by hand, directly from the
[lxp-firmware](https://github.com/jsharkey/lxp-firmware) analysis, which traced every
register through the factory firmware (ceaa-07xx) and its HMI and cross-checked it against the
manual and the protocol PDF.  Each register entity carries a comment linking to its doc in
[`docs/wiring/ARM-UART5-dongle/`](https://github.com/jsharkey/lxp-firmware/tree/main/docs/wiring/ARM-UART5-dongle)
and that doc's confidence rating.

* Only fields rated **high** or **very high** are published to Home Assistant.  Everything else
  is still read, as `internal: true`, so a poll stays a few large reads.  To publish one, remove
  its `internal: true` (and give it a proper block if you want units in HA).
* Holding registers (settings) are read by a second `modbus_controller` (`inverter_1_hold`)
  every 5 minutes, at boot, and when the inverter comes back online.  Published settings are
  writable `number`, `select` and `switch` entities in the `config` category.
* Settings packed into a shared register (bit flags, 2-bit enums, hour/minute bytes, fan bytes)
  are written read-modify-write from an internal copy of the whole register (`hrNNN_raw`), so a
  write never clobbers the neighbouring settings.
* The factory firmware serves up to 127 registers per read, so reads are only limited by
  ESPHome's own 125-register cap.  `reuse_previous_range: true` lets one read span registers
  nothing reads.

### EG4 18kPV

`18kpv.yaml` is built the same way, from the lxp-firmware 18kPV pass: the factory firmware
FAAB-1Bxx (display FAAB-1B1C) traced through its DWIN LCD and cross-checked against the
protocol PDF and the 18kPV manual.  Each register entity links to its doc (the doc's
`### 18kPV` section) and carries the 18kPV confidence.  The rules above apply, plus:

* Telemetry is two reads (IR 0-124, 125-174) and settings two more (HR 1-125, 126-237).  The
  18kPV answers IR 186-499 with zeros and IR 500+ with an exception, so nothing reads there.
* After every settings write the holding registers are re-read.  The factory refuses some
  writes (out of range, or gated): e.g. the peak-shaving powers (HR 206/232) need *Grid
  peak-shaving* on first, and *Grid regulation*/*Grid type* (HR 203/205) accept only the values
  that match the factory flag HR 1 bit 3 (US split-phase units: the US standards and
  240V/120V or 208V/120V).  The re-read shows the value the inverter actually kept.
* The power settings (AC charge, charge first, forced discharge, peak-shaving) are in 0.1 kW on
  the 18kPV, not the PDF's percent.

### Other models

There are no other model TSVs in this repo at the moment.  To generate sensor code for another
model, write a TSV that summarizes its registers (see `lxp_auto.py` for the columns) and run:

> ```
> python3 lxp_auto.py < model.tsv > model_auto.yaml
> ```

Then merge it into the main file with the `packages` feature.
