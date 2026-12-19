# Register mapping rules

How the hand-written model configs (`12000xp.yaml`, `18kpv.yaml`) turn the
[lxp-firmware](https://github.com/jsharkey/lxp-firmware) register analysis into
ESPHome entities. Follow these when you add, change or regenerate a register entity.
If a rule doesn't fit, raise it and change this file before you break it in a YAML.

Each rule is marked:

- **current**: the YAMLs already follow it.
- **adopted**: agreed, but the YAMLs don't follow it yet. The next pass over each
  YAML brings it in line, and the README follows.

## Source and confidence

1. **The analysis is the only source** (current). Every register entity comes
   from the per-register docs in lxp-firmware
   [`docs/wiring/ARM-UART5-dongle/`](https://github.com/jsharkey/lxp-firmware/tree/main/docs/wiring/ARM-UART5-dongle).
   The Modbus protocol PDF, other ESPHome projects and older TSVs are not sources.
   Name, unit, scale, sign, range and enum values all come from the analysis, even
   where the PDF says otherwise (e.g. the 18kPV power settings are 0.1 kW, not the
   PDF's percent).

2. **Each model is rated on its own** (current). `12000xp.yaml` uses the
   *12000XP confidence* column and `18kpv.yaml` the *18kPV confidence* column
   (the doc's `### 18kPV` section). One model's rating is never evidence for the
   other, and neither is its manual
   ([provenance.md](https://github.com/jsharkey/lxp-firmware/blob/main/docs/wiring/ARM-UART5-dongle/provenance.md)).

3. **Only high and very high make it in** (current for publishing; adopted for
   reading, see rule 10). A field enters the YAML only if its rating on that
   model is **high** or **very high**. Medium, low, conflict and unrated
   fields stay out.
   - When a field's attributes are rated separately, use the provenance rule for
     *traced*: every name, unit/scale and value/enum attribute must be high or
     very high. A **range or default** conflict doesn't disqualify it. Leave out
     the range in question, or use only the part of it that is proven.
   - If some enum values are proven and others aren't, map only the proven ones.
     Anything else falls through to the raw value (see the IR 0 lambda).

4. **Every entity cites its doc and rating** (current). Put a comment on each
   entity with the full GitHub link to its register doc and the rating, in the
   form `(confidence: <rating>[; note])`. Add the note when it changes how the
   field is mapped: a partial enum, an inferred bit split, or an attribute rated
   differently from the rest.

## Naming

5. **IDs are the analysis field names** (current). Use the field name the
   analysis gives, e.g. `FunctionEn1_ubPVGridOffEn`, `stSysEnable_*`, `Pload`,
   `VgridL1N`.
   - Suffixes: `_BMS` for BMS-reported limits (IR 81-106), `_holding` for a
     holding register whose name is also used by an input register
     (`FWVer_holding`, `BatCellVolt_holding`), `_hi` / `_lo` / `_bN` for one
     byte or bit of a register, `_human` for a decoded text copy of a numeric
     entity, `_calc` for an ESP-side calculation that shadows a device value,
     and `hrNNN_raw` for whole-register copies.
   - If another ESPHome config used a different ID, keep a comment
     `# Other ESPHome projects may have labeled this <OldId>` above the entity,
     so people can find it when they migrate.
   - `UnknownNNN` / `UnusedNNN` are for registers the analysis couldn't name
     and for those it shows the factory hard-codes to 0. Under rule 3 these
     no longer appear in the YAML.

6. **Names are what the HMI/LCD and manual show** (current). The `name:` is
   the label a user sees on the inverter's own screen or in its manual, written
   in sentence case (`'AC charge P1 start hour'`), not the PDF's label.

## Entity shape

7. **Telemetry and settings use separate controllers** (current). Input
   registers go on `inverter_1` (60 s). Holding registers go on `inverter_1_hold`
   (300 s), which is also re-read at boot, when the inverter comes back online,
   and after every settings write (`hold_refresh`). The re-read shows what the
   inverter actually kept, because the factory refuses some writes.

8. **Settings are writable, in `config`** (current). A holding field that
   passes rule 3 becomes a `number`, `select` or `switch` with
   `entity_category: config`, using the min, max and step the analysis proves.
   A holding field with no meaningful write (serial number, firmware version)
   stays a read-only sensor in `diagnostic`. Fields that belong to the inverter
   rather than to live energy flow (versions, clocks, counters, raw words) go in
   `diagnostic`.

9. **Bitfields are split into single entities** (current). A register that
   packs several fields (flag words, 2-bit enums, hour/minute bytes, fan bytes)
   gets one entity per field: `switch` for a writable bit, `binary_sensor` for a
   read-only bit, `select` for a multi-bit enum, `number` for a byte value.
   - Writes are read-modify-write from an internal whole-register copy
     (`hrNNN_raw`), so a write never clobbers its neighbours. If the copy hasn't
     been read yet, refuse the write with a log warning rather than guess.
   - A read-only status code whose values combine from bits (IR 0) keeps its
     decoded text entity too, and its bits become binary sensors. Note in the
     comment when reading it as bits is our inference.
   - The raw word may also be published as a `disabled_by_default` diagnostic
     hex text sensor, for debugging the split.

10. **HH:MM settings use ESPHome `datetime` time entities** (adopted). A time
    of day stored as an hour byte and a minute byte (the AC charge, AC-first,
    charge-first, forced-discharge and peak-shaving periods) becomes one `datetime` entity with `platform: template` and
    `type: time`. It replaces the separate hour and minute `number`s.
    - Its state comes from the register's `hrNNN_raw` copy. Its `set_action`
      writes the hour and minute bytes read-modify-write (rule 9), then
      re-reads the settings.
    - A start/end pair is two `datetime` entities, e.g. `AC charge P1 start`
      and `AC charge P1 end`. Each must pass rule 3 on its own.
    - The ID drops the `Hour` / `Minute` part of the analysis name, e.g.
      `ACChgStart` (from `ACChgStartHour` / `ACChgStartMinute`). Keep an
      `Other ESPHome projects may have labeled this` comment that names both
      old IDs.

## Reads

11. **Only read what passes rule 3; gaps in reads are fine** (adopted). This
    replaces "read everything as `internal: true` to keep the reads few and
    large". A register that isn't high or very high on that model isn't in the
    YAML at all, not even as internal, so ESPHome splits its reads around the
    gaps.
    - The exception is a whole-register `hrNNN_raw` copy, which stays when a
      field that passes rule 3 needs it for read-modify-write (rule 9) or for
      a `datetime` (rule 10). It's read only for that.
    - Don't add `reuse_previous_range` or filler entities to bridge a gap.
    - A read can be at most 125 registers (ESPHome's limit; the factory serves
      127). Never read where the model answers with an exception (18kPV IR
      500-4999).

## Derived values

12. **Calculated entities sit next to the device's own** (current). Template,
    `integration` and `total_daily_energy` sensors are fine for values the
    inverter doesn't provide (PV total power, load energy integrated from
    Pload). They must only use published inputs, and the comment must say why
    the device's own value can't be used (e.g. IR 171/172 always read 0 on the
    12000XP). If the device provides the value at high or very high, publish
    that instead of a calculation.

## Open questions

The current YAMLs have exceptions that rules 3 and 11 would remove. They need a
decision before the next pass:

- **12000XP AC charge P1-P3 end times** (HR 69/71/73) are rated medium but
  published "with the matching start time". Under rule 10 they'd become `datetime`
  ends, but rule 3 would drop them.
- **12000XP IR 170 `Pload`** is rated medium but published, because it's the
  inverter's own load value and the source of `Eload_day` / `Eload_all`.
- **Unrated helpers** such as `State_code` (the numeric copy of IR 0 that the
  bit binary sensors use) aren't covered by rule 11's `hrNNN_raw` exception.
  The proposal is to allow any internal copy that a published entity needs.
