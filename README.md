This is a collection of ESPHome examples that connect to the RS485 Modbus connection of these popular solar hybrid inverters:

* EG4 18kPV-12LV
* EG4 6000XP
* EG4 12000XP
* LuxPower LXP-LB-EU 12K

The EG4 12000XP, 18kPV and 6000XP configs are written by hand from the lxp-firmware analysis (see below).  The rules for how registers become entities are in [MAPPING.md](MAPPING.md).  `lxp_auto.py` can still generate sensor code for other models from a per-model TSV file.

## Usage

The most user-friendly way to get started is using M5Stack ATOM and TAIL485 modules:

* [M5Stack ATOM](https://docs.m5stack.com/en/core/ATOM%20Lite)
* [M5Stack TAIL485](https://docs.m5stack.com/en/atom/tail485)

First copy `secrets.yaml.example` to `secrets.yaml` (git ignores it) and fill it in: the
API/OTA key (`openssl rand -base64 32`), your Wi-Fi and your timezone.  Then build and flash
in the normal way:

> ```
> esphome run 12000xp.yaml
> ```

If the device can't join your Wi-Fi (for example after the password changes), it brings up a
hotspot named after itself.  Join it with the old Wi-Fi password and a captive portal lets you
enter new Wi-Fi details, so there's no need to take it off the inverter to reflash.

The configs are split into packages: `common.yaml` (API, OTA, Wi-Fi, and the inverter clock,
which is HR 12-14 on every model) and `m5stack-atom-tail485.yaml` (board, logger and RS485 UART
pins).  For other hardware, replace the `hardware:` package with your own that provides the
same `uart_modbus_inverter_1` id.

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
manual and the protocol PDF.  [MAPPING.md](MAPPING.md) has the rules; in short:

* Each register entity carries a comment with a `what:` line, the description the analysis
  chose for the field from all its sources, a `via:` link to its doc in
  [`docs/wiring/ARM-UART5-dongle/`](https://github.com/jsharkey/lxp-firmware/tree/main/docs/wiring/ARM-UART5-dongle)
  (where the rating is), and any `note:` on how it's mapped.
* Only fields rated **high** or **very high** on the 12000XP are in the file at all.  Lower-rated
  registers aren't read, so ESPHome splits its reads around the gaps.  The only internal entities
  are the `hrNNN_internal` copies of packed settings registers (and of the clock words).
* Holding registers (settings) are read by a second `modbus_controller` (`inverter_1_hold`)
  every 5 minutes, at boot, when the inverter comes back online, and after every write, so
  Home Assistant shows what the inverter actually kept.  Settings are writable `number`,
  `select`, `switch` and `datetime` entities in the `config` category.  Charge and discharge
  periods are `datetime` times (for example *AC charge P1 start*).
* Settings packed into a shared register (bit flags, 2-bit enums, fan bytes) are written
  read-modify-write from its `hrNNN_internal` copy, so a write never clobbers the neighbouring settings.
* A value shown undecoded is named *… (raw)*; its decoded text keeps the plain name.  The
  operating mode is `State` (*Operating mode (raw)*) and `State_human` (*Operating mode*).
  Faults and warnings are `FaultCode` / `WarningCode` (*Fault codes (raw)*, the 32-bit word),
  `FaultCode_human` / `WarningCode_human` (*Fault codes*, a list such as `E016 Relay fault,
  W003 Meter communication failure`) and the `FaultCode_summary` / `WarningCode_summary`
  problem sensors (*Fault codes summary*).  On the 12000XP the battery's own words are
  `FaultCode_BMS` / `WarningCode_BMS` (*Battery fault codes (raw)*, `0xNNNN`) with
  `FaultCode_BMS_summary` / `WarningCode_BMS_summary`.
* Values ESPHome calculates end in `_calc`.  Load power and energy are built from the inverter's
  own terms and counters (`Pload_calc`, `Eload_day_calc`, `Eload_all_calc`).
* Grid, EPS and inverter-output settings are named by scope and role: *Grid nominal …*,
  *EPS nominal …*, *Grid connect …*, *Grid trip …* and *Inverter …* (MAPPING.md rule 7a), e.g.
  *Grid trip under-voltage 1 (LV1)* and *Inverter power factor setpoint*.
* Lead-acid-only settings end in *(lead-acid)* and use the `mdi:car-battery` icon.
* Telemetry the inverter's own home screen shows is a normal sensor; everything else is in the
  `diagnostic` category.  So on the 12000XP the energy counters are diagnostic (its home screen
  shows none), while on the 18kPV the PV, charge, export and consumption energies are normal.

### EG4 18kPV

`18kpv.yaml` is built the same way, from the lxp-firmware 18kPV pass: the factory firmware
FAAB-1Bxx (display FAAB-1B1C) traced through its DWIN LCD and cross-checked against the
protocol PDF and the 18kPV manual.  Each register entity links to its doc's `### 18kPV`
section, where its 18kPV rating is.  The rules above apply, plus:

* The 18kPV answers IR 186-499 with zeros and IR 500+ with an exception, so nothing reads there.
* Load power and energy are the inverter's own: `Pload` (IR 170) and `Eload_day` / `Eload_all`
  (IR 171-173).  `Pload_home` (IR 114) is the LCD home page's load figure.
* `GenPower` (IR 123) and `Paccouple` (IR 153) are the generator and AC-couple powers the LCD
  home page shows.  `Paccouple` is provisional, pending a test on a real AC-coupled unit.
* Only *Standby* of the IR 0 codes is rated above medium on the 18kPV, so `State_human` names
  only that and shows other codes as hex.
* The factory refuses some writes (out of range, or gated): e.g. the peak-shaving powers
  (HR 206/232) need *Grid peak-shaving* on first, and *Grid regulation profile* and *Grid
  nominal voltage* (HR 203/205) accept only the values that match the factory flag HR 1 bit 3
  (US split-phase units: the US standards and 240V/120V or 208V/120V).  The re-read after the write shows what it kept.
* The power settings (AC charge, charge first, forced discharge, peak-shaving, max export) are
  in 0.1 kW on the 18kPV, not the PDF's percent.

### EG4 6000XP

`6000xp.yaml` is built the same way, from the lxp-firmware 6000XP pass: the factory firmware
ccaa-xx12xx traced through its segment LCD and cross-checked against the protocol PDF, the
6000XP manual and the Monitor Center.  Each register entity links to its doc's `### 6000XP
serving (ccaa-xx12xx)` section, where its 6000XP rating is.  The rules above apply, plus:

* Names follow the 6000XP manual and LCD where they differ from the 12000XP's, e.g. *PV charge
  priority stop SOC*, *Max AC input power*, *Parallel type* (`NoPL` / `1PH` / `3PH`), *Parallel
  phase setting* (`P1`-`P3`), *AFCI protection* and *RSD function*.  Select options are the
  values the LCD shows.
* Load power and energy are calculated as on the 12000XP (`Pload_calc`, `Eload_day_calc`,
  `Eload_all_calc`): the 6000XP's firmware computes IR 170 with the same equation (ARM parity).
  The AC-couple terms (`Paccouple`, `Eaccouple_day`, `Eaccouple_all`) are in by provisional user
  override, as on the 12000XP, pending a test on an AC-coupled unit.  The PV totals
  (`Ppv_calc`, `Epv_day_calc`, `Epv_all_calc`) are there too, and the PV and grid-import energies
  are normal sensors, as on its home screen.
* The fault and warning lists show codes only (`E016, W003`): the per-bit names aren't rated on
  the 6000XP, whose LCD shows just the number.
* *Generator L1-N voltage* / *Generator L2-N voltage* (IR 195/196) are the LCD's Gen1/Gen2 pages.
* *Lithium type (raw)* is a number: none of the brand values is proven on the 6000XP.
* Write ranges are what the 6000XP factory accepts (e.g. charge and discharge currents 0-110 A,
  *Max AC input power* to 8.0 kW, generator rated power to 7370 W), where its manual differs.
* HR 11 (reset, reboot) isn't served on the 6000XP, so there are no command buttons.

### File layout

Each model's config is split in three, so no one file gets unwieldy.  `12000xp.yaml` is the
one you build; its `packages:` block folds in the other two, plus the shared `common.yaml` and
`m5stack-atom-tail485.yaml`:

* `12000xp_ir.yaml`: the input-register (telemetry) entities on `inverter_1`, and the
  template entities built from them.
* `12000xp_hr.yaml`: the holding-register (settings) entities on `inverter_1_hold`, the
  template entities built from them, and the HR 11 command buttons.
* `12000xp.yaml` itself: the Modbus bus and controllers, the settings-refresh script, and the
  few entities that are neither (WiFi signal).
* `common.yaml`, shared by every model: API, OTA, Wi-Fi and the inverter clock (HR 12-14):
  its sync, *Force sync time* and *Inverter clock*.

`18kpv.yaml` and `6000xp.yaml` are split the same way.  Ids are shared across the three files, so a template in
one can read an entity in another.  Copy all three (and `common.yaml` and `m5stack-atom-tail485.yaml`) when you take a config.

### Other models

There are no other model TSVs in this repo at the moment.  To generate sensor code for another
model, write a TSV that summarizes its registers (see `lxp_auto.py` for the columns) and run:

> ```
> python3 lxp_auto.py < model.tsv > model_auto.yaml
> ```

Then merge it into the main file with the `packages` feature.
