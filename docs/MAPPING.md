# Register mapping rules

How the AI-generated model configs (`12000xp/12000xp.yaml`, `18kpv/18kpv.yaml`,
`6000xp/6000xp.yaml`, `xr60/xr60.yaml`, each with its `_only.yaml` package beside it, `gridboss/gridboss.yaml`,
and the files they share in `common/`) turn the [lxp-firmware](https://github.com/jsharkey/lxp-firmware)
register analysis into ESPHome entities. Follow these when you add, change or regenerate a register entity.
If a rule doesn't fit, raise it and change this file before you break it in a YAML.

Each rule is marked:

- **current**: the YAMLs already follow it.
- **adopted**: agreed, but the YAMLs don't follow it yet. The next pass over each
  YAML brings it in line, and the README follows.
- **goal**: a feature we've agreed to build. The design below is the target, not
  yet code.

## Source and confidence

1. **The analysis is the only source** (current). Every register entity comes
   from the per-register docs in lxp-firmware
   [`docs/wiring/ARM-UART5-dongle/`](https://github.com/jsharkey/lxp-firmware/tree/main/docs/wiring/ARM-UART5-dongle)
   (summary table: `fields.md`). The Modbus protocol PDF and other ESPHome
   projects are not sources. Name, unit, scale, sign, range and enum values
   all come from the analysis, even where the PDF says otherwise (e.g. the 18kPV
   power settings are 0.1 kW, not the PDF's percent).

2. **Each model is rated on its own** (current). `12000xp.yaml` uses the
   *12000XP confidence* column, `18kpv.yaml` the *18kPV confidence* column
   `6000xp.yaml` the *6000XP confidence* column and `xr60.yaml` the *XR 60 confidence* column.
   `gridboss.yaml` uses the analysis's own table for it, `fields-gridboss.md`. In a register's own doc they
   are the tables in its `## 12000XP`, `## 18kPV`, `## 6000XP`, `## XR 60` and `## GridBOSS` sections, each with
   that model's unit, scale and decimals too. One model's
   rating is never evidence for another, and neither is its manual
   ([provenance.md](https://github.com/jsharkey/lxp-firmware/blob/main/docs/wiring/ARM-UART5-dongle/provenance.md)).

3. **Only high and very high are published** (current). A field reaches Home
   Assistant only if its rating on that model is **high** or **very high**.
   Medium, low, conflict and unrated fields aren't published. They may still be
   read by an entity that is `internal: true` (rule 18).
   - The **XR 60** has no screen, so there EG4's app or Monitor Center can make a field high
     (owner decision 2026-12,
     [provenance.md](https://github.com/jsharkey/lxp-firmware/blob/main/docs/wiring/ARM-UART5-dongle/provenance.md#a-model-with-no-screen-owner-decision-2026-12)).
     The rule here is the same: only high is published.
   - A **user override** in the analysis counts at its leading rating, e.g.
     the 6000XP's IR 153 *high (user override, provisional …)* is in, and the
     12000XP's IR 170 *low (user override …)* is out. Say "provisional" in the entity's comment.
   - When a field's attributes are rated separately, use the provenance rule for
     *traced*: every name, unit/scale and value/enum attribute must be high or
     very high. A **range or default** conflict doesn't disqualify it. Leave out
     the range in question, or use only the part of it that is proven.
   - If some enum values are proven and others aren't, map only the proven ones.
     Anything else shows the raw value (see rule 9).

3a. **Per-pack battery readings are sub-devices, on every model** (current, user
   override 2026-12). `common/battery_packs.yaml` reads the per-pack BMS bank
   (IR 5000 + 30 × slot + field) and `common/battery_pack.yaml` holds the
   entities of one pack, as an ESPHome sub-device. It's included once per pack:
   `total_battery_packs` in `dongle.yaml`, 0 (the default) to 28.
   - **Override of rule 3:** voltage, SOC, SOH, cycle count, cell temperatures and
     voltages and the ID are published on every model, and so are the fields known
     from the battery's own firmware: capacity, current, current limits, discharge
     end voltage, charge / discharge allowed, cell numbers and firmware version.
     Many are rated only medium. The file header says so instead of a `note:` on
     each entity.
   - Not published: the protection and alarm bits (IR 5000-5001, low), the
     charge-voltage reference (IR 5004) and the sensor numbers (IR 5016).
   - File a slot by the pack number in the high byte of its register 26 (IR 5026,
     5056, 5086, 5116), never by its position: with more than four packs the slots
     rotate. Read all 120 registers at once, never part of the range. Exception: the XR 60 from
     FCAA-08xx doesn't serve the number (`PackNumber_until`), so there it comes from an ID like
     `Battery_ID_05`, or from the position with four packs or fewer. Other packs are left out.
   - 28 is the most the 12000XP and 6000XP ever show, so it's the limit on every
     model.
   - IDs are the analysis field names plus `_<pack>`, counting from 1
     (`PP_S2_W0_1`). Names leave out the pack, since the sub-device carries it.
   - The inverter's own battery readings and settings (IR 4, 5, 81-107, HR 99-102
     and so on), which cover the whole bank, are ordinary shared groups (`battery.yaml`,
     `battery_setup.yaml` and `discharge.yaml`, rule 4a), each model on its own rating.

3b. **HR 15 `ComAddr` (the inverter's Modbus address) is never exposed or written** (current,
   owner decision 2026-12). A write moves the inverter to the new address at once, and the
   dongle, still polling the old one, loses all contact until `modbus_address` in `dongle.yaml`
   is changed and it's flashed again.
   - No entity on any model, not even an internal one, whatever its rating (very high on the
     18kPV). Nothing else may write it either: no script, button, or multi-register write that
     spans it. `modbus_address` is set by hand to match the inverter.
   - *Reset all settings to default* (HR 11 bit 1) puts HR 15 back to 1 on the 18kPV and 6000XP.
     That's the inverter's own doing, and only matters if `modbus_address` isn't 1. The
     button's `note:` says so.

4. **Every entity carries its description and doc** (current, owner decision
   2026-12). Put a comment block **directly above the entity's `id:`** line,
   with the keys right-aligned and long values wrapped under the value:

   ```yaml
     - platform: modbus_controller
       modbus_controller_id: inverter_1_hold
       # what: Inverter serial number: ten ASCII characters, two per register, SN[0] in
       #       the low byte of HR 2. ...
       #  via: lxp-firmware/docs/wiring/ARM-UART5-dongle/topics/identity.md
       # note: Other ESPHome projects may have labeled this SerialNumber
       id: SN
   ```

   - `what:` is the description the analysis chose for the field: the
     `description` column of the table in the doc's `## Fields` section, which
     reconciles every source (Modbus PDF, each model's HMI/LCD and manual, the
     LuxPower twins, the Monitor Center). Copy it as written, per-model remarks
     included; don't write our own. A field split into hour and minute bytes
     (rule 14) takes both rows' descriptions; a 32-bit pair takes its low
     word's.
   - Where no row describes the entity (a `_calc`, a `_human` built from several
     registers), `what:` says in our words what it shows, and for a
     `_calc` gives the equation. An `hrNNN_internal` copy says so and
     lists the register's fields.
   - `via:` is the doc's path in lxp-firmware: the file in `topics/` that explains the
     entity's register. The docs are sorted by subject, and `data/files.yaml` there says
     which file has which register. In the 18kPV files, add `#18kpv` to
     point at the doc's 18kPV section, and in the 6000XP files
     `#6000xp`. If a field draws on several docs, give
     one `via:` line for each.
   - Entities several models share live in a shared file in `common/`: `core.yaml` (the
     device entities and the clock sync, which only writes HR 12-14) or one `<group>.yaml` per
     group (rule 4a). They give one `via:` line for each model that publishes
     them: the plain path for the 12000XP, then the `#18kpv` and `#6000xp`
     ones. A `note:` that holds for one model only starts with that model
     (`note: 6000XP: ...`).
   - The rating isn't repeated in the comment: rule 3 decides whether the entity
     is in the file at all, and `via:` leads to the doc's section for that
     model, where the rating and its reasons are. A user override is the
     exception: say *Published by user override (<rating>): <why>* in a `note:`,
     and say "provisional" if the override is.
   - `note:` is optional and can repeat. Use it for anything that changes how
     the field is mapped: a partial enum, an inferred bit split, a provisional
     override, a gated write. Also use it for the ID another ESPHome config used
     (`Other ESPHome projects may have labeled this <OldId>`), so people can find
     the field when they migrate. Leave that note out when the old ID is the
     same as ours or differs only in case.
     - List several old IDs in one note: `<A>, <B> or <C>`. After a `;`, say so
       when the old ID would mislead: the other project means something the
       register doesn't carry on this model, uses the same ID for a second
       register, or implies another unit.
     - The snake_case IDs were matched by register address, from each project's
       source in 2026-12:
       [nicolaERTT/esp32-luxpower](https://github.com/nicolaERTT/esp32-luxpower),
       [jostd/esphome-luxpower-8k-10k](https://github.com/jostd/esphome-luxpower-8k-10k),
       [paulsteigel/luxpower_sna](https://github.com/paulsteigel/luxpower_sna),
       [selwynm99/luxpower_sna](https://github.com/selwynm99/luxpower_sna)
       (older IDs of the same component) and
       [lito1024/esp-luxpower](https://github.com/lito1024/esp-luxpower). They
       are names to search for, not evidence of what a register means (rule 1).
   - For a one-line `{...}` entity, put the block directly above its line.
   - For a template entity, `via:` names the doc of the register(s) it's built
     from.

4a. **The subject picks the file, and the model picks which files load** (current, owner decision
   2026-12). `common/<group>.yaml` holds every entity of one subject, whatever registers it's in, for
   every model, including the ones only some models publish.
   [DETAILS.md](DETAILS.md#file-layout) lists the groups, which started from the topics in the
   analysis. `dongle.yaml`, the file that's built, includes `core.yaml` first and the model YAML last,
   so the model's values replace the shared files' defaults.

   **Loading a group**

   - `core.yaml` includes each group on the `condition:` `supports_<group>`, which is `false` until the
     model YAML says `true`. So a new model, or a forgotten line, leaves a group out.
   - A group is left out where a model has nothing of it, or only registers that do nothing there: its
     hidden entities would only add reads. A model must also leave out a group whose registers it
     refuses (rule 16: `bus_negative.yaml` on the 18kPV) or uses for something else
     (`diagnostics.yaml` on the 12000XP and 6000XP).
   - Split a group in two when a model has one part of it and nothing of the other: that is why
     `pv_charge_priority.yaml` isn't in `pv.yaml`.

   **What differs within a group** comes from `substitutions:` in each model YAML, named `<id>_<key>`.
   Substitutions are global: a name means the same thing in every file.

   - `<id>_internal` is `internal:` on an entity that not every model with the group publishes. It
     defaults to `true` in the shared file, and a model sets it to `false` only
     where the field passes rule 3 there. So a new model, or a forgotten line,
     hides an entity and never publishes an unproven one. A `note:` says where it's
     published, and why it's internal elsewhere.
   - `supports_<feature>` inside a group is one switch for entities that always come and go
     together, used instead of an `<id>_internal` for each: `supports_pv3` in `pv.yaml` (the third PV
     input and its share of the PV sums; 18kPV and XR 60).
   - A range, unit, step, option list or the like that differs between models (`GenChgStartVolt_max`,
     `GenRatePower_unit`, `EPSVoltageSet_options`) has no default, so a model never takes another
     model's value (rule 2). Leaving out a number fails the build, but a
     missing unit only prints an *is undefined* warning, so read the output of
     `esphome config`. Set them for an internal entity too.
   - The exception is an entity only one model publishes: that model's numbers are written
     in place, with no substitution, since the others never show it. A second model that publishes it
     needs a substitution first. Limits that follow the size of the inverter or the voltage of its
     battery are substitutions even so (`PVChgFirstStopVolt_max`), as every new model will differ.
   - `<id>_kw_since` is for a register whose unit changed in a firmware update: the first
     communication firmware (HR 9 high byte) with the new unit. The entity shows one unit
     either way. HR 176 `MaxGridInputPower` is whole W before ceaa-07xx (12000XP) and
     ccaa-xx12xx (6000XP). `BatCurrent_BMS_tenths_since` is the same for IR 98 (0.01 A before).
   - `<id>_since` is for a register that an older firmware doesn't have, or uses for something
     else: the first communication firmware where it's right. See *Which firmware has what*.
   - `<id>_address` is for the same reading at another register on one model:
     `VgridL1N` / `VgridL2N` are IR 193/194 on the 12000XP and 6000XP, IR 140/141 on the
     18kPV (see rule 5).
   - `<id>_name` and `<id>_icon` are for a field with one meaning more on some model: HR 91
     `EPSFreqSet` is also the rated grid frequency on the 18kPV.
   - `State_human_cases`, `FaultCode_names` and `WarningCode_names` are the parts of a lambda that
     differ: the texts each model has proven (rule 23).

   **Which file**

   - A field that means something else on one model, and is published there, is a separate entity
     with its own ID (18kPV `NoDisChgReason`). If the other models publish the register from a
     shared file, that one is internal there.
   - An ID that two models use for entities of another type or meaning can't be in a shared file. It
     goes in `<model>/<model>_only.yaml`, one copy per model: *Battery protocol* (HR 0 bits 10-14), what
     AC charging is based on (HR 120 bits 1-3), the parallel settings (HR 112-113), RSD (HR 179 bit
     14) and `ExitReason1`. An entity that only one model has, in a group with nothing else to load it
     by, goes there too: fans 4 and 5, and HR 204.
   - A field that also controls something outside the group on one model stays in
     that model's own file, with a `note:` in both files: the 18kPV's HR 179 bit 9
     (`ACChgOperatingMode`) selects for grid and generator charging alike, so it's
     in `18kpv_only.yaml`, not `generator.yaml` or `ac_charge.yaml`.
   - A register that only repeats another one is left out, even at high, with a
     `note:` on the one we keep: IR 13 `GenVoltMirror` on the 12000XP and 6000XP is the
     same RAM as IR 121 `GenVolt`. Where only one model repeats it, it's internal
     on that model: IR 77 bit 2 (`ACInputType_b2`) on the 18kPV, a copy of HR 179 bit 11.
   - **IR 77 bit 3 (smart load power present) is never published** (owner decision
     2026-12): it only says that bit 4 is on and IR 232 `Psmart` isn't zero, so IR 232
     already tells you. Bit 4 (smart load active) is different: it tells a port that is on
     with nothing drawing from one that is held off, which both read 0 W.
   - The energy counters go with the power reading they add up, not in a group of their own, and
     time windows go with the feature they control.
   - The selector of SOC or voltage thresholds is in `discharge.yaml`, though `ac_couple.yaml` and
     `smart_load.yaml` follow it too. Those two share a port, but each has its own file.
   - The rectifier readings (IR 17, 32, 48-49) aren't settings, so they're in `inverter.yaml`, not
     `ac_charge.yaml`.
   - **`hrNNN_internal` copies**: a register whose fields are in several groups (HR 0, 1, 21,
     110, 120, 179, 226) has its one copy in `inverter_core.yaml`, so no shared file depends on a model
     YAML for it. A register that only one file uses has its copy in that file.
   - **In `core.yaml` itself**: the serial number, the firmware version and the clock, which any device
     on this bus has. `core.yaml` has to build with every group left out. The model, *Standby*, the HR 11
     buttons and the switches for the whole unit are in `inverter_core.yaml`.

## Naming

5. **IDs are the analysis field names** (current). Use the field name the
   analysis gives in the doc's `## Fields` table (`fields.md`'s `field` column),
   with `.` written as `_`, e.g. `FunctionEn1_ubPVGridOffEn`, `VgridL1N`,
   `Einv_day`, `Einv_all`. Where a register holds different quantities on
   different models, the analysis has one row per meaning (its `models` column
   says which model each applies to): use the name on the row for that model. On
   the 18kPV, IR 13 is `NoDisChgReason` and not `VacS`, IR 14 `GridOnOffCount`,
   IR 21/22 `ExitReason1`/`ExitReason2` and IR 67 `OcpCount` (IR 151 from
   FAAB-26xx on). The same quantity
   keeps one ID even at another address: IR 140/141 on the 18kPV are
   `VgridL1N`/`VgridL2N`, like IR 193/194 on the others (rule 4a). A name that
   joins two bytes splits between them: IR 145 `StatusPre_SubStatus` is
   `StatusPre` and `SubStatus`. Analysis names that already end in
   `_day`, `_all`, `_BMS`, `_L1N` and so on keep those endings. Add our own
   suffix only in these cases:

   | suffix | when to use it | example |
   |---|---|---|
   | `_holding` | a holding register whose analysis name is also an input register's ID | `ChargeVoltRef_holding` (HR 99; IR 83 is `ChargeVoltRef`) |
   | `_hi`, `_lo`, `_bN` | one byte or bit of a register when the analysis names the register but not that part | `Foo_hi`, `Foo_b3` |
   | `_human` | a text template that shows another entity of ours the way the HMI/LCD or manual writes it (an enum code as its text, a flag word as hex). It's read-only and always sits next to the entity it decodes | `State_human`, `ACInputType_human` |
   | `_summary` | a `problem` binary sensor that is on when any bit of a fault or warning word is set (rule 23) | `FaultCode_summary`, `FaultCode_BMS_summary` |
   | `_internal` | an internal numeric copy of a whole register, used for read-modify-write edits (rule 13) or as the source of a template (HR 0/1 for *Model*). Named by register, never published | `hr068_internal`, `hr179_internal` |
   | `_calc` | any value the ESP calculates (a template, `integration` or `total_daily_energy` sensor that combines or derives readings), whether or not the device serves a value of the same name. It goes last, after any `_day` / `_all` | `Pload_calc`, `Ppv_calc`, `Epv_day_calc`, `Eload_all_calc`, `PFeps_calc` |

   - `_human`, `_internal` and `_summary` are views of one register, not
     calculations, so they don't take `_calc`.
   - `_hex` is retired. We don't publish a split register's whole word, not even
     disabled by default; its `hrNNN_internal` copy stays internal.
   - `_raw` is retired as an ID suffix, so it can't be mistaken for the
     ` (raw)` name tag of rule 6, which marks a published entity that shows a
     value undecoded.
Neither do `datetime` entities (rule 14).
   - `_code` is retired: the numeric copy of IR 0 becomes `State` itself
     (rule 9).
   - `UnknownNNN` / `UnusedNNN` (registers the analysis couldn't name, or that
     the factory hard-codes to 0) can't pass rule 3, so they no longer appear.

6. **Names are what the HMI/LCD and manual show** (current). The `name:` is
   the label a user sees on the inverter's own screen or in its manual, written
   in sentence case (`'AC charge P1 start'`), not the PDF's label. Rule 7b
   then rewords it so related settings sort together. This is how a new
   entity is named. An existing one keeps its name when a label changes in the
   analysis (rule 7c).

   **Undecoded values are tagged ` (raw)`** (current). A published entity
   that shows a code, flag word or whole register undecoded ends its name in
   ` (raw)` and stays `diagnostic`. Its decoded text keeps the plain name,
   with no tag, and its `_summary` problem sensor adds ` summary` to that
   plain name:

   | entity | ID | name |
   |---|---|---|
   | raw code (rule 9) | `State` | *Operating mode (raw)* |
   | its text (rule 9) | `State_human` | *Operating mode* |
   | raw fault word (rule 23) | `FaultCode` | *Fault codes (raw)* |
   | its list (rule 23) | `FaultCode_human` | *Fault codes* |
   | its problem sensor (rule 23) | `FaultCode_summary` | *Fault codes summary* |
   | raw BMS word (rule 23) | `FaultCode_BMS` | *Battery fault codes (raw)* |
   | its problem sensor (rule 23) | `FaultCode_BMS_summary` | *Battery fault codes summary* |

   - The same goes for every rule 9 pair (`ACInputType` *AC input source
     (raw)*, `MasterOrSlave`, `SingleOrThreePhase`) and for the
     warning words (*Warning codes (raw)*, *Warning codes*, *Warning codes
     summary*, and the *Battery warning codes …* BMS ones).
   - A raw word with no decoded view takes the tag too
     (`BatStatus_INV` *Battery status (inverter summary, raw)* becomes
     *Battery status (inverter summary) (raw)*). So does a debug or reason
     code nothing decodes, on every model that publishes it: IR 21 *Run trace
     and next status (raw)* (12000XP, 6000XP) and *Exit reason 1 (raw)*
     (18kPV), IR 22 *Exit reason 2 (raw)* (the exit reasons show as hex), and the 18kPV IR 144/145 *Inverter
     or rectifier limit reason (raw)*, *Status pre (raw)* and so on. A measured
     value (a voltage, a power) is never tagged.
   - *Battery* is used in place of the HMI's `BMSEvent1` / `BMSEvent2`
     labels, an exception to the HMI/LCD label above (owner decision,
     2026-12). Those labels
     don't say what the words hold to a Home Assistant user.
   - **Values the battery's BMS reports are named *Battery …*** (owner
     decision, 2026-12), whatever the screen calls them: the IR 81-106 block,
     *Battery charge current maximum* (IR 81 `MaxChgCurr`), *Battery
     discharge current maximum* (IR 82), *Battery charge voltage reference* (IR 83),
     *Battery discharge end voltage* (IR 84), *Battery current* (IR 98
     `BatCurrent_BMS`), *Battery cell voltage maximum* (IR 101) and so on. Not
     *BMS …*: Home Assistant users know the battery, not its BMS. It also keeps
     them apart from the inverter's own settings of the same kind, which say
     where they apply (HR 100 *Battery discharge off-grid end voltage*,
     rule 7b).
   - HR 110 bit 4 (`FunctionEn1_ubChgLastEn`) is *Battery charge last*, where the
     18kPV LCD says `Charge last` (owner decision, 2026-12), so it sorts with the
     other battery settings.
   - Renaming an entity changes its Home Assistant unique ID, so HA starts it
     as a new entity and the old one's history stays behind. List the renames
     in the commit that applies this rule.

   **No `/` in a name** (current, ESPHome rule). ESPHome reserves `/` as a URL
   path separator: it warns (2026.12 does) and swaps the character for a
   look-alike (U+2044), and from ESPHome 2027.7.0 a `/` in a `name:` fails the
   build. Where an HMI/LCD label has one, write it as words: `/` between two
   alternatives becomes ` or `, with the abbreviations it joins spelled out
   (18kPV `Inv/Rec LimitReason` is *Inverter or rectifier limit reason (raw)*,
   `SOC/Volt` is *SOC or voltage*). The LCD label stays findable in the
   entity's `what:` line. `esphome config` prints the warning, so check its
   output after adding a name.

7. **Power and energy fields are named as one family** (current, owner
   decision 2026-12). A quantity the inverter serves as a power and a pair of
   energy counters takes one friendly name, *Fooish*, and all three use it,
   on every model:

   | ID | name |
   |---|---|
   | `Pfoo` | *Fooish power* |
   | `Efoo_day` | *Fooish energy today* |
   | `Efoo_all` | *Fooish energy lifetime* |

   The friendly name for each stem:

   | stem | friendly name | entities |
   |---|---|---|
   | `inv` | *Inverter* | `Pinv` *Inverter power*, `Einv_day` *Inverter energy today*, `Einv_all` *Inverter energy lifetime* |
   | `rec` | *Rectifier* | `Prec` *Rectifier power*, `Erec_day` *Rectifier energy today*, `Erec_all` *Rectifier energy lifetime* |
   | `touser` | *Import from grid* | `Ptouser` *Import from grid power*, `Etouser_day` *Import from grid energy today*, `Etouser_all` *Import from grid energy lifetime* |
   | `togrid` | *Export to grid* | `Ptogrid` *Export to grid power*, `Etogrid_day` *Export to grid energy today*, `Etogrid_all` *Export to grid energy lifetime* |
| `charge` | *Battery charge* | `Pcharge` *Battery charge power* |
| `chg` | *Battery charged* | `Echg_day` *Battery charged energy today*, `Echg_all` *Battery charged energy lifetime* |
| `dischg` | *Battery discharged* | `Edischg_day` *Battery discharged energy today*, `Edischg_all` *Battery discharged energy lifetime* |
| `eps` | *EPS* | `Peps` *EPS power*, `Eeps_day` *EPS energy today*, `Eeps_all` *EPS energy lifetime* |
| `gen` | *Generator* | `GenPower` *Generator power*, `Egen_day` *Generator energy today*, `Egen_all` *Generator energy lifetime* |

   - These are owner decisions. They take the place of the HMI/LCD label
     of rule 6 for these fields, because the screens word them differently per
     model and per page.
   - The friendly name goes with the analysis ID's stem, not with the
     quantity. The analysis names battery charge power `Pcharge` but its
     energy `Echg`, so the power is *Battery charge* and the energy *Battery
     charged*. An ID that doesn't follow the `Pfoo` shape still takes its
     family's name (rule 5 keeps the ID): IR 123 `GenPower` is *Generator
     power*.
   - Stems already named alike in both YAMLs follow the same pattern: `pv`
     *PV* (`Ppv1` *PV1 power*, `Epv1_day` *PV1 energy today*), `discharge`
     *Battery discharge* (`Pdischarge`), `accouple` *AC couple*, `load`
     *Load*. A stem not in either list keeps its rule 6 name until one is
     agreed here.
   - A `_calc` entity (rule 21) takes the name of the value it stands for, with
     no tag: `Ppv_calc` *PV power*, `Epv_day_calc` *PV energy today*,
     `Eload_all_calc` *Load energy lifetime*.
   - A `Foo_day` entity always ends in ` today` and its `Foo_all` partner in
     ` lifetime`, with the same full name in front. Don't use "total", "all"
     or "cumulative".
   - The friendly name is the same whether a model reads the value or
     calculates it, so an automation or dashboard written against one model
     reads the same on the other.

7a. **Grid, EPS and inverter-output settings are named by scope and role**
   (current, owner decision 2026-12). A setting that says what the grid or the
   output is rated to be, when to join the grid, when to trip off it, or what
   the inverter's AC output does, is named *<scope> <role> <quantity>*, so the
   settings sort into small groups in Home Assistant and none reads like a
   measurement. Like rule 7, this takes the place of the HMI/LCD label of
   rule 6, because the screens word these differently per model and some have
   no screen at all.

   | scope and role | means | names |
   |---|---|---|
   | *Grid nominal …* | what the grid is rated to be (the profile the protection table follows) | HR 91 on the 18kPV *Grid nominal frequency*; HR 205 *Grid nominal voltage*; HR 203 *Grid regulation profile* |
   | *EPS nominal …* | what the off-grid output is rated to be | HR 90 *EPS nominal voltage*; HR 91 on the 12000XP *EPS nominal frequency* |
   | *Grid connect …* | when the inverter joins the grid | HR 23 *Grid connect delay*, HR 24 *Grid reconnect delay*, HR 25/26 *Grid connect voltage low/high*, HR 27/28 *Grid connect frequency low/high* |
   | *Grid trip …* | the protection limits that take it off the grid | HR 29-40 *Grid trip under-voltage 1 (LV1)*, *Grid trip over-voltage 1 time (HV1)*, …; HR 41 *Grid trip over-voltage, moving average*; HR 42-53 *Grid trip under-frequency 1 (LF1)*, *Grid trip over-frequency 1 time (HF1)*, … |
   | *Inverter …* | what the inverter's own AC output does, wherever the power goes (house, EPS port or grid) | HR 60 *Inverter active power limit*, HR 59 *Inverter reactive power mode*, HR 61 *Inverter reactive power setpoint*, HR 62 *Inverter power factor setpoint* |

   - The scope follows what the register does on that model, not its analysis
     name. HR 91 `EPSFreqSet` is the rated grid frequency on the 18kPV (writing
     60 reloads the 60 Hz protection table), so it's *Grid nominal …* there,
     but only the off-grid output frequency on the 12000XP, so *EPS nominal …*.
   - A trip limit keeps the LCD's level code in brackets (*LV1*, *HF2*), so the
     18kPV's grid table can still be matched to its entities. Levels are
     numbered as the LCD numbers them; a limit and its trip time share the
     name, the time adding ` time` before the bracket.
   - *Limit* is a ceiling (HR 60: the most output allowed, % of rated power);
     *setpoint* is a target the inverter holds (HR 61/62, in the mode HR 59
     picks). *Inverter* is rule 7's family name for `Pinv`, which these
     settings act on. Don't use *Grid* for them: they apply on every model,
     whether or not the power is exported.
   - A grid or EPS setting not in the table takes the pattern too, with the
     closest role; add it here.

7b. **Names sort related settings together** (current, owner decision
   2026-12). Home Assistant lists entities alphabetically, so a name leads with
   what it belongs to and puts the varying part last. Like rule 7a, this
   rewords the HMI/LCD label of rule 6, on every model, wherever the label
   doesn't already fit.

   - **Pairs are *start* / *end*.** The first half of a pair says *start* and
     the second *end*, never *begin* or *stop* (owner decision 2026-12; an
     earlier *begin* / *end* wording, used only so the first half sorted first,
     was dropped): *AC charge P1 start* / *AC charge P1 end*, *AC charge start
     SOC* / *AC charge end SOC*, *Generator charge start voltage*, *Smart load
     start SOC*, *Smart load start PV power*, *AC couple start voltage*,
     *Peak-shaving P1 start*, *Peak-shaving start SOC 1*, *PV charge priority
     end SOC*, 18kPV *Forced discharge end SOC* and HR 116 *Battery discharge
     start import power*. The 18kPV's *Start / Stop AC charge …*
     (HR 158-160, HR 67) take the other models' *AC charge start voltage*, *AC
     charge end SOC* and so on. A threshold puts *start* / *end* before its
     quantity (*start SOC*, not *battery SOC start*). A start with no end is
     left alone (HR 22 *PV start voltage*, the start-up voltage). Time windows
     are numbered *P1*, *P2* in every group, even where the screen says *T1*.
   - **The selector says *based on*.** A select that chooses whether a
     group of thresholds is read as SOC or voltage is named *<group> based on*,
     so it sorts first in the group it controls (*based* before *end* and
     *start*): *AC charge based on* (HR 120 bits 1-3; 18kPV HR 179
     `ACChgOperatingMode`), *Battery discharge control based on* (HR 120 bits
     4-5; 18kPV HR 179 `DischgOperatingMode`), *Generator charge based on* (HR
     120 bit 7). The 18kPV has no separate generator selector: `ACChgOperatingMode`
     covers both grid and generator charging there. Smart load (HR 213-216) and AC
     couple (HR 220-223) have no selector of their own: on the 12000XP they
     follow *Battery discharge control based on* (traced), so there is no *Smart
     load based on*. Don't publish a second select for the same bits.
     The 18kPV's HR 120 bits 1-3 are not a selector but a switch, *AC charge
     start threshold* (owner decision 2026-12): on, charging waits for the
     start SOC or voltage; off, the start level is ignored. The LCD's
     `According to SOC/Volt` reads like *AC charge based on*, so it isn't used.
   - **Options say *SOC* or *Voltage*.** A select's options name the quantity
     plainly, not as the screen abbreviates it (`Use Vol`, `Use Bat V`,
     `Voltage (VOL)`, `Use SOC %`, `According to Bat SOC`): *SOC*, *Voltage*,
     *Time*, *SOC and time*, *Voltage and time*, *Disable*. The `what:` line
     keeps the screen's wording. Renaming an option changes the state Home
     Assistant records, so list option renames in the commit too.
   - **Options are written alike on every model.** The same register's
     options use the same text on every model that serves them, in sentence
     case: HR 0 battery type *No battery*, *Lead-acid*, *Lithium*. A value
     with a unit has a space before the unit (*50 Hz*, *208 V*, *240/120 V*, *50 Ah*). A
     ratio is written *N:1* (HR 110 CT ratio *1000:1*, *3000:1*, *2000:1*).
     Screen abbreviations are spelled out (HR 20 *DC source*, *One string,
     both MPPTs*, *Two independent strings*, not `dc` / `P` / `S`; HR 112 *Not
     parallel*, *Single phase*, *Three phase*, not `NoPL` / `1PH` / `3PH`, and
     on the 18kPV *Single phase master*, *Three phase master*; HR 146
     *Appliance (APL)*; HR 113 *U phase*, *V phase*, *W phase*, not `P1`-`P3`, and IR 113's
     *Parallel phase* text *U*, *V*, *W*). The `what:` and
     `note:` lines keep the screen's wording.
   - **Battery discharge settings start *Battery discharge*.** The inverter's
     own discharge settings are named *Battery discharge …*, so they sort
     with the BMS's *Battery …* values (rule 6): *Battery discharge current
     limit* (HR 102, paired with HR 101 *Battery charge current limit*),
     *Battery discharge control based on*, 18kPV *Battery discharge or charge
     limit reason (raw)* (IR 144 high byte). The levels
     that stop a discharge say where they apply, then *end* and the quantity
     (not *cut-off*, owner decision 2026-12):

     | register | name |
     |---|---|
     | HR 125 `SOCLowLimitForEPSDischg` | *Battery discharge off-grid end SOC* |
     | HR 100 `CutVoltForDischg` | *Battery discharge off-grid end voltage* |
     | HR 105 `EOD` | *Battery discharge on-grid end SOC* |
     | HR 169 `OngridEOD_Voltage` | *Battery discharge on-grid end voltage* |

     The 12000XP and 6000XP HR 253/254 are *Battery discharge recovery margin
     SOC* / *… voltage*: a margin above the end level, not a level itself. They follow
     the SOC or voltage discharge mode, not the battery type, so they aren't
     marked *(lead-acid)* (rule 8).

     They don't clash with IR 84 *Battery discharge end voltage*, the
     battery's own figure, which has no *on-grid* or *off-grid*.
   - **Lead-acid settings start *Battery*** and end in ` (lead-acid)` (rule
     8): *Battery absorb voltage (lead-acid)* (HR 99), *Battery float voltage
     (lead-acid)*, *Battery equalization
     period (lead-acid)*, *Battery capacity (lead-acid)* (HR 147), *Battery
     capacity preset (lead-acid)* (the HR 0 capacity index), 18kPV *Battery
     discharge derate start voltage (lead-acid)* (HR 118).
   - **Other battery settings start *Battery*** too: *Battery protocol*
     (HR 0 bits 10-14, the screens' *Lithium Type* / *Lithium brand*; *Battery
     protocol (raw)* on the 6000XP).
   - **Parallel-system settings start *Parallel*,** with one name per register
     on every model: HR 112 `SetSystemType` is *Parallel system type* and HR
     113 `SetComposedPhase` *Parallel composed phase* (18kPV: its `_human`, and
     *Parallel composed phase (raw)*), not *Set …*, *Parallel type*, *Parallel
     role setting* or *Parallel phase setting*.
   - **Phases are written *L1-N*, *L2-N*** in names, never *L1N* / *L2N*:
     *EPS L1-N voltage*, *EPS L2-N energy today*, *Grid L1-N voltage*. IDs keep
     the analysis spelling (`VepsL1N`, rule 5).
   - **Ceilings end in *limit***, after the thing they limit, not *Max …*
     first (rule 7a): HR 101 *Battery charge current limit*, HR 103 *Export
     to grid power limit*, HR 176 *Import from grid power limit*, HR 177 *Generator input
     power limit*, HR 198 *Generator charge current limit*, HR 168 *AC charge
     current limit*, 18kPV HR 66 *AC charge power limit*, HR 74 *PV charge
     priority power limit*, HR 82 *Forced discharge power limit* and HR 206/232
     *Peak-shaving power limit 1/2*. One name covers
     each model's unit.
   - **PV charge priority** (the 6000XP manual's wording) names the HR 75 /
     HR 201 end thresholds: *PV charge priority end SOC* and *… end voltage*. The
     group is only on the 18kPV (`supports_pv_charge_priority`, rule 4a),
     whose `Charge first(PV)` settings take the name too: HR
     21 bit 11 *PV charge priority*, HR 74 *… power limit*, HR 76-81 *… P1
     start* and so on.
   - **Switches don't end in *enable***: a switch already shows on or off
     (HR 110 *Buzzer*, *Green function*, *Battery ECO*; 18kPV *AC charge*,
     *Export to grid*; HR 179 *Generator boost*, *Smart load*, *AC couple*).
     HR 179 bit 14 `RSDDisable` is an exception by owner decision: *RSD enable*
     (12000XP), *RSD function* (6000XP), both on = enabled, and the 18kPV's
     *RSD disable*, on = disabled.
   - **HR 179 bit 15** `GridAlwaysOn` is *Smart load always on with grid* on
     every model: it's the smart-load port that stays on.
   - **IR 77 bit 2** is *AC couple active* (enabled and engaged) on the 12000XP and 6000XP.
     It's internal on the 18kPV, where it only mirrors the HR 179 bit 11 enable (owner
     decision 2026-12).
   - **IR 77 bit 4** is *Smart load active* (enabled and engaged) on the 12000XP and 6000XP,
     internal on the 18kPV, where it isn't traced.
   - **Numbered parts take a space**: *Fan 1 max speed*, *Fan 4 slope*, *DC
     bus 1 voltage*. *PV1*, *PV2*, *PV3* keep the screen's spelling.
   - **Temperatures are named by the LCD's code**, *Temperature (T1)* and
     *Temperature (T2)* (IR 65/66) on every model, and the 18kPV's *Temperature
     (T0)* (IR 64) and *Temperature (T3)* (IR 108): what each channel measures
     differs per model and is in the `what:` line.
   - **DC bus voltages start *DC bus***: IR 38/39 *DC bus 1 voltage* / *DC bus
     2 voltage*, IR 120 *DC bus positive voltage*, IR 554 *DC bus negative
     voltage*.
   - **Plain words, not acronyms the user won't know**: HR 21 *PV isolation
     protection* (not *ISO enable*), HR 179 *PV arc-fault protection* and the button
     *Clear PV arc fault* (not *AFCI …* or *PV arc*), HR 226 *Neutral-ground bond* (not
     *N-PE connect (inner)*), *Wi-Fi signal*.
   - A new name follows these patterns. If one doesn't fit, add the case here.

7c. **Our names are kept; the analysis doesn't rename them** (current, owner
   decision 2026-12). The names, option texts and `_human` texts in these
   YAMLs have been refined on purpose: by rules 6-8, by owner decisions, and
   by passes that make the same register read the same on every model. They
   take precedence over the labels the analysis uses. A label that changes in
   lxp-firmware (in `fields.md`, a doc's `## Fields` table, or
   a newly cited HMI/LCD label) is not a reason to rename an entity.
   - **What a pass does change:** the `what:` line (rule 4 copies the
     analysis's description as written) and the ID if the analysis renames the
     field (rule 5). Neither changes what Home Assistant shows. The name stays.
   - **Same register, same name on every model.** When an entity is added to
     one model, or a model is regenerated, a field that another model already
     publishes takes that model's name and option texts, not a fresh one from
     the analysis or the screen. Differences are only for a different
     underlying concept (rule 7a's HR 91 *EPS nominal …* vs *Grid nominal …*,
     IR 21 *Run trace and next status (raw)* vs the 18kPV's *Exit reason 1
     (raw)*). A different unit or scale alone keeps the name.
   - **Ask before renaming.** A pass proposes a rename, and doesn't commit
     one, until the owner confirms it. That covers renaming an entity or an
     option, changing a switch's polarity, and changing which concept an
     existing name stands for. The proposal lists each entity's register,
     model, current name and proposed name, and gives the reason. Reasons that
     can justify a rename: the analysis now traces the field as something else
     (a different quantity, scope or polarity), a unit or scale change that
     would make the name wrong, or a rule here that the name breaks. A
     reworded label, a new manual or screen source, or a different
     capitalisation in the analysis isn't a reason on its own.
   - **What needs no confirmation:** naming a new entity whose register no
     model publishes yet, by rules 6-8; adding an option or a `_human` text
     for a value newly proven (rule 3), written in the style of its
     neighbours; and removing an entity that no longer passes rule 3.
   - A confirmed rename is listed in its commit (rule 6), and an owner
     decision that sets a pattern is added to rules 6-8.

8. **Lead-acid-only fields are marked** (current). A field whose HMI/LCD label
   or manual entry says it applies to lead-acid batteries gets:
   - the name suffix ` (lead-acid)` and the prefix *Battery* (rule 7b), e.g.
     *Battery float voltage (lead-acid)*;
   - `icon: mdi:car-battery`. No other entity uses this icon.

   Examples are HR 99 *Lead-Acid Charge Voltage*, HR 144 *Lead-Acid Floating
   Voltage*, HR 147 *Lead-acid Capacity*, and the 18kPV *Charge › Lead-acid*
   page (HR 118 and others). A field the HMI shows for every battery type (such
   as HR 100's cut-off voltage) isn't marked, even if it matters most without
   a BMS.

## Entity shape

9. **Status and enum registers come as a pair** (current). A coded register is
   published two ways, and only these two:
   - **the register itself** under its analysis ID, `diagnostic`, named
     ` (raw)` (rule 6): a numeric sensor, or a hex text sensor where the table
     below says so (IR 0 `State`);
   - **`<ID>_human`**: a text sensor that maps each code proven at high or very
     high (rule 3) to its HMI/LCD or manual text, as a fixed lookup of whole
     codes. Any other code shows as raw hex (`0x19`), so nothing is hidden.

   **Don't decode a status code into its bits** (owner decision, 2026-12). Even
   where the codes look built from bits (IR 0's `0x0C` = PV charge + PV
   on-grid), publish no per-bit or per-part binary sensors (`State_<Part>`).
   That holds even if the analysis rates the bits, because the bit ratings and
   the code ratings drift apart and the split confuses more than it helps.
   Automations that need a part match on `State` or `State_human`. This rule is
   for status/enum codes only. Packed settings and flag words are still split
   (rule 13), and fault and warning words keep their lists and problem sensors
   (rule 23).

9a. **A ` (raw)` value shows as hex or as a number, by what it is** (current,
   owner triage 2026-12). Hex, as `0x` text, if it packs bits or several codes,
   or if the codes are written in hex by the screens or manuals. A plain number
   if it's a small enum or the screen shows decimal digits.

   | ` (raw)` entity | shown | why |
   |---|---|---|
   | IR 0 *Operating mode* | hex `0xNN` | mode bits; the Modbus PDF, 6000XP LCD and manual write the codes in hex |
   | IR 60-63 *Fault codes*, *Warning codes* | hex, 8 digits | one bit per code |
   | IR 99/100 *Battery fault / warning codes* | hex | the battery's flag bits, though the screens print decimal |
   | IR 95 *Battery status (inverter summary)* | hex | known flag bits (`0x10`, `0x02`, `0x01`), though the HMI prints decimal |
   | IR 21 *Run trace and next status* (12000XP, 6000XP) | hex | two one-byte codes in one word |
   | *Exit reason 1* / *2* (12000XP IR 582; 18kPV IR 21/22) | hex | the 12000XP HMI prints hex. The 18kPV LCD prints the same codes in decimal; hex on both, so they compare |
   | IR 77 *AC input source*, IR 113 *Parallel role / phase*, HR 113 *Parallel composed phase* | number | enums of 0-3 |
   | HR 0 *Battery protocol* (6000XP) | number | the LCD shows a number |
   | 18kPV IR 13 *No discharge or charge reason*, IR 144 *… limit reason* | number | the LCD shows each byte as two decimal digits, one code per digit on IR 13 |
   | 18kPV IR 145 *Status pre*, *Sub status* | number | the LCD shows decimal; no bits known |

   - **The firmware version is one text, `FWVersion_calc` *Firmware version*, built the same way on
     every model** (owner decision 2026-12): HR 7-8, a dash, HR 9 high, HR 10 low, the last two as two
     hex digits each (`ceaa-0202`). The bytes have no entities of their own, raw or decoded.
     This overrides rule 20 for HR 9 high, medium on the 12000XP and 18kPV. The 6000XP's HR 9 low
     (redundant CPU), which its LCD and release names also show, is left out.
   - **`Model` has a dash between HR 1 and HR 0 on every model** (owner decision 2026-12), though the
     18kPV LCD prints none.
   - **HR 21 bit 9 is a switch named *Standby*, on when the bit is 0**, on every model (owner decision
     2026-12), as the 18kPV LCD's checkbox shows it. The 12000XP HMI's *Normal/Standby* isn't followed.

10. **Telemetry and settings use separate controllers** (current). Input
    registers go on `inverter_1` (`telemetry_interval`, 60 s by default). Holding
    registers go on `inverter_1_hold` (300 s), which is also re-read at boot and when the inverter comes back
    online (`hold_refresh`). After every applied batch of edits (rule 15) both
    controllers are read at once (`full_refresh`: holding, then input), without
    waiting for their next interval. The re-read shows what the inverter
    actually kept, because the factory refuses some writes, and the telemetry
    shows the edit's effect right away.
    - A template `sensor` or `text_sensor` built from input registers has
      `update_interval: never`, and the last of its registers to be read, the one with the
      highest address, has an `on_value` that updates it (`component.update`). With a timer of its
      own it can run before that pass's registers arrive, or partway through them, and show the
      previous pass's value (issue #28). If the last register is in a file that a model
      without the calculation also uses, the `on_value` goes next to the calculation, with `!extend`
      (`load_calc.yaml`). The battery packs' entities are updated at the end of `scan_packs`.

11. **Entity category follows the HMI/LCD overview page** (current). Published
    telemetry that the inverter's main overview (home) page shows gets no
    `entity_category`, so it's a normal sensor. All other published telemetry is
    `diagnostic`. Settings are `config` (rule 12). The source is each model's own
    home column in `fields.md` (`12000XP home` / `18kPV home` / `6000XP home`): its leading `yes`
    or `no`, user overrides included.
    - **User override:** the generator voltages and frequency, `GenVolt` (IR 121),
      `GenFreq` (IR 122) and `GenVoltL1N` / `GenVoltL2N` (IR 195-196), are
      `diagnostic` on every model (owner decision 2026-12), although `fields.md`
      says *yes* for `GenVolt` and `GenFreq` on the 12000XP and for `GenFreq` and
      the two leg voltages on the 6000XP. One value for all three
      keeps them out of the per-model substitutions (rule 4a). It's not a mistake: don't
      change them back from the home column.
    - **User override:** PV strings are `diagnostic`, PV sums are normal, on every
      model (owner decision 2026-12). Each string's voltage, power and energy
      (`Vpv1`-`3`, `Ppv1`-`3`, `Epv1`-`3_day` / `_all`) is `diagnostic`; the
      calculated `Ppv_calc`, `Epv_day_calc` and `Epv_all_calc` (rule 21) have no
      category. `fields.md` differs by model and shows most strings on the home
      page. It's not a mistake: don't change them back from the home column.
    - **User override:** all the EPS telemetry in `eps.yaml` is `diagnostic` on
      every model too (owner decision 2026-12), although `fields.md` says *yes* for
      `VepsR`, `Feps` and `Peps` (IR 20, 23-24) on the 12000XP and 18kPV, and for
      `Feps` and the per-leg voltages and powers (IR 127-130) on the 6000XP.
    - **User override:** the grid readings in `grid.yaml` have one category on every
      model (owner decision 2026-12), where the 6000XP's home column differs from the
      other two. `VacR` (IR 12) is normal, though the 6000XP home page doesn't show it.
      `VgridL1N` / `VgridL2N` and the import energies `Etouser_day` / `Etouser_all`
      (IR 37, 58-59) are `diagnostic`, though the 6000XP's does.
    - **User override:** the battery readings in `battery.yaml` have one category
      on every model (owner decision 2026-12). Normal: `Vbat`, `SOC`, `Pcharge`,
      `Pdischarge`, `Echg_day` and `Edischg_day` (IR 4, 5 low byte, 10, 11, 33, 34), though
      the 12000XP and 6000XP home pages don't show `Echg_day` and none shows `Edischg_day`.
      `diagnostic`: all the rest, though the 18kPV's shows `Echg_all` (IR 50-51) and the
      6000XP's `BatCapacity` (IR 97).
    - A field split by bits or bytes is judged per part (SOC is on the 12000XP
      home page, SOH, the other byte of IR 5, isn't).
    - A calculated entity takes the category of the value it stands for: normal
      when every register it's built from is on the home page, else
      `diagnostic` (`PFeps_calc` and its per-leg pair: Seps isn't shown).
      `Pload_calc` is normal: it stands for the 12000XP's area 7 house figure,
      which no register serves.
    - For a coded register, the readable entities follow the home column
      (`State_human`, `FaultCode_human` and `FaultCode_summary`). The raw register stays `diagnostic`, as rules 9 and 23
      say.
    - Holding registers have no home column (`—`), so a read-only holding
      value stays `diagnostic` (rule 12).

12. **Settings are writable, in `config`** (current). A holding field that
    passes rule 3 becomes a `number`, `select`, `switch` or `datetime` with
    `entity_category: config`, using the step the analysis proves and the range below.
    A holding field with no meaningful write (serial number, firmware version,
    a mirror of another register), or whose write range the
    analysis doesn't prove on that model, stays a read-only `diagnostic` sensor. Writes go through
    the edit queue (rule 15).
    - **Every write goes through the `write_holding` script** (owner decision 2026-12),
      which is where `settings_read_only` refuses all but the clock (HR 12-14), and the clock
      too when `sync_inverter_clock` is off. So every
      writable `number`, `select` and `switch` has a `write_lambda` that calls it, publishes
      the new value and returns `{}`. Without one, ESPHome writes the register itself.
      `tools/check_writes.py` checks this.
      A block that the inverter takes only whole and with function 16 (the 18kPV's weekly
      schedule, a day at a time, and its meter CTs, HR 248-251) goes through `write_holding_multi`,
      which refuses the same way. Its entities are templates, as their reads need handling of
      their own.
      The one exception is `experimental_firmware_update`: it writes no registers, and refuses to
      send anything itself when `settings_read_only` is on.
    - **The range is the most conservative of the manual's and the firmware's** (owner decision
      2026-12): the higher minimum and the lower maximum. Each `min` and `max` says what both are,
      on its own line, wherever the number is written (the model YAML, or in place):

      ```yaml
      EOD_max: 90  # manual says 90, firmware enforces 100
      ```

      Write `manual silent` where no manual gives a range, and `firmware enforces nothing` where the
      factory accepts any word. If only the firmware has a range, use it; if neither has, the field
      stays read-only. A number the model keeps internal says `internal here; not a proven range`.
      A range that is the same on every model that publishes the entity is written in place in the
      shared file; otherwise it's a substitution in each model YAML.
    - **Firmware enforces** means the widest value the factory accepts once the registers it is
      checked against have been moved. Many limits are relative (HR 100 can't pass HR 169, HR 214
      stays 2 V under HR 213), so with the defaults loaded the inverter takes less, and refuses a
      write that crosses its partner. The ranges in the `what:` text are the analysis's (rule 4),
      often measured at the defaults: where they differ, the inline comment is the one we use.
      Measured in emulation (2026-12) on the ceaa-07xx, FAAB-1Bxx and ccaa-xx12xx images, not on
      real units.
    - **Manual says** means the newest EG4 manual for that model that gives the setting a range.
      Where a manual's text and its portal screenshots differ, the text counts. A spec-sheet limit
      counts where the setting has no range of its own. The Modbus PDF and the Monitor Center
      Overview aren't manuals.

      | model | manual, newest first |
      |---|---|
      | 12000XP | v1.2.3: HMI settings pp.52-57, portal pp.65-68 |
      | 18kPV | v2.7.6 (few ranges: spec p.2, AC coupling section 7.5), then v2.4.2 portal pp.46-53 |
      | XR 60 | none gives a range |
      | GridBOSS | v2.0.8: a few, such as the generator's times and current |
      | 6000XP | v1.7.3 LCD settings pp.41-52, then v1.6.3 portal pp.29-32, then the LuxPower SNA-US 6000 |

    - Where the choice needs a reason:
      - `BatteryCapacity` (HR 147), 12000XP and 6000XP: no manual range and a firmware limit of
        65535 Ah, so the Modbus PDF's 10000 is the top.
      - `GenRatePower` (HR 177), 18kPV: 21.6 kW is the manual's generator input limit (v2.4.2);
        `MaxGenChgBatCurr` (HR 198), 18kPV: 250 A is its *Max. charge/discharge current* (v2.7.6 p.2).
      - `SystemChargeSOCLimit` (HR 227) and `wCT_PowerOffset` (HR 119), 18kPV: no manual range, and
        the firmware takes 10-255 and any word. EG4's site and app agree on 10-101 % and
        ±1000 W for this model, so those are the ranges (user override 2026-12).
      - XR 60, every number: its manual gives none, so the range is what the firmware takes, narrowed to
        what EG4's app and site offer for this model. Some firmware limits alone would be no help, such as
        2240 A, or any word for the generator's kW. Where EG4 offers more than the firmware takes, the
        firmware's limit stands.
      - GridBOSS, every number: the same. The shedding voltages go by the firmware alone, as EG4 offers the
        AC couple's ranges there, which leave out the default start of 54.0 V.
      - `ACChgBatCurrent` (HR 168), 12000XP: the manual says 0-250 A twice (HMI text, portal
        screenshot) and 0-100 A once (portal text, p.65). We use 250.
      - AC couple (HR 220-223), 18kPV: the factory defaults (100 %, 255 %, 59.5 V, 80 V) lie above the
        manual's ranges, so they can be read but not set again from here. The start SOC goes to 99 %,
        which the newest manual tells you to use for frequency shifting, not the older portal's 80.
      - `ACCoupleStartSOC` (HR 220), 12000XP: 99 %, the same (2026-12). The manual's
        text gives no range, and wants the start within 5-10 % of an end that goes to 100 %, which
        the 80 in its portal screenshot doesn't allow.
      - `GenRatePower` (HR 177), 12000XP: firmware before ceaa-07xx accepts 18000 W, and that is its
        default, but EG4 has since lowered the limit to 15000 W, so we offer no more than that.
      - Grid connect and trip points (HR 25-53), 18kPV: the EG4 manuals give no numbers, so these
        are the firmware's. The LuxPower LXP manual's trip limits belong to one grid standard (Rule 21),
        so they aren't applied.

13. **Bitfields are split into single entities** (current). A register that
    packs several fields (flag words, 2-bit enums, hour/minute bytes, fan bytes)
    gets one entity per field: `switch` for a writable bit, `binary_sensor` for
    a read-only bit, `select` for a multi-bit enum, `number` for a byte value.
    - Writes go through `write_holding_bits` with the field's mask. It reads the register
      first, so a write never clobbers its neighbours, even if they changed since the last
      poll. The `hrNNN_internal` copy is only for showing the new value at once. If it hasn't
      been read yet, refuse the edit with a log warning rather than guess.

14. **HH:MM settings use ESPHome `datetime` time entities** (current). A time
    of day stored as an hour byte and a minute byte (the AC charge, AC-first,
    charge-first, forced-discharge and peak-shaving periods) becomes one
    `datetime` entity with `platform: template` and `type: time`. It replaces
    the separate hour and minute `number`s.
    - Its state comes from the register's `hrNNN_internal` copy, whose `on_value` updates
      it, so it has `update_interval: never`. Its `set_action`
      queues an edit of both bytes (rules 13, 15).
    - A start/end pair is two `datetime` entities, e.g. *AC charge P1 start* and
      *AC charge P1 end* (rule 7b). Each must pass rule 3 on its own.
    - The ID drops the `Hour` / `Minute` part of the analysis name, e.g.
      `ACChgStart` from `ACChgStartHour` / `ACChgStartMinute`. The `note:` names
      both analysis fields and any older IDs.

15. **Setting edits are queued and applied as a batch** (goal). Changing a
    `number`, `select`, `switch` or `datetime` does **not** write to the
    inverter. It queues an edit inside ESPHome, and nothing is written until
    the user applies the batch.
    - **Queue:** edits are kept per register, as a mask and bits on top of that
      register's `hrNNN_internal`. Several fields in one packed register become one
      write. One field counts as one edit, however often it's changed. Setting a
      field back to the value last read from the inverter removes its edit.
    - **Order:** the queue keeps registers in the order the user changed them
      in the UI, and applies them in that order. This lets the user put a gate
      first, e.g. turn on *Peak-shaving* before setting the 18kPV
      peak-shaving powers (HR 206/232). When a register already in the queue
      is changed again (the same field or another field in it), its earlier
      place is dropped. The register moves to the end, carrying all its queued
      bits.
    - **Showing edits:** an edited entity shows its queued value right away. A
      settings re-read while edits are queued updates the raw copies, but the
      queued bits stay on top, so the re-read doesn't undo an edit.
    - **`Apply edits`** (button, `config`): writes each edited register once,
      in queue order, read-modify-write against its latest raw copy. Then it
      clears the queue and runs a full read pass of holding and input registers
      (`full_refresh`, rule 10).
    - **Rejected edits:** a register is rejected if its write fails (a Modbus
      exception or timeout), or if the re-read after the apply doesn't show the
      queued bits. Every field edit in a rejected register counts as not
      applied.
    - **`Discard edits`** (button, `config`): clears the queue, shows every
      entity's last-read value again, and sets the status to `0 edits pending`.
    - **`Pending edits`** (text sensor, `config`) shows one of:
      - `0 edits pending`, `1 edit pending`, `8 edits pending`;
      - after an apply where all were kept: `8 edits applied at 2026-12-19
        14:05:33` (local time from `sntp_time`);
      - after an apply with rejections: `7 of 8 edits applied at 2026-12-19
        14:05:33; HR123, HR456 rejected`.

      An applied message stays until the next edit is queued or the queue is
      discarded.
    - The queue lives in RAM. A reboot drops it, and the status is then
      `0 edits pending`.
    - Commands aren't edits and still act at once: the clock sync (HR 12-14),
      and any button-style command register.

## Reads

16. **Never read where the inverter answers with an exception** (current). An
    exception fails the whole read, so the good registers next to it are lost
    too. This holds for internal entities as well. The 18kPV answers IR 500-4999
    with an exception, so nothing reads there. The per-pack BMS bank at IR 5000-5126
    is served on every model (rule 3a). The 18kPV answers IR 186-499 with zeros:
    nothing is published from there, but an internal entity may read it.

17. **A read is at most 125 registers** (current). That's ESPHome's limit. The
    factory serves up to 127.

18. **Internal entities may quietly read what rule 3 keeps out** (current, owner
    decision 2026-12). A register that isn't high or very high on that model may
    be read, as long as the entity is `internal: true` there. ESPHome never
    announces an internal entity to Home Assistant or sends its states, and Home
    Assistant can't write to it.
    - Use it for the entities of a shared file that only other models publish
      (rule 4a), for an internal helper (`hrNNN_internal`, `irNNN_internal`) that
      a published entity needs, for read-modify-write or as a template source, and
      for a term of a traced firmware equation (rule 20).
    - `disabled_by_default: true` isn't enough: Home Assistant is told about those.
    - Don't build a published entity from an internal one that fails rule 3,
      except as rule 20 allows, and don't write to one.
    - The model has to serve the register without an exception (rule 16).
    - Gaps in reads are fine: don't add `reuse_previous_range` or filler entities
      just to bridge one.
    - Splitting a read around a gap costs an extra command. These are kept cheap with
      `turnaround_time: 150ms` on the `modbus:` hub, the quiet time before each
      command (ESPHome's default is 600 ms). Not yet checked on an inverter: if reads
      time out or fail their CRC, raise it.

## Derived values

19. **Calculations follow the firmware** (current). When the YAML calculates
    something the inverter doesn't serve (or that the analysis retired), use the
    equation the analysis found in that model's factory firmware, not a
    community formula. Cite it with `via:` and write the equation in the
    comment.

20. **Calculations use inputs that pass rule 3, or terms of a traced equation**
    (current). Normally a calculation uses only inputs rated high or very high
    on that model. The exception is a register that is a term of an equation
    the analysis traced in that model's firmware (rule 19). It may be read
    even if its own rating is below the bar, because the trace shows how the
    firmware uses it, whatever the register means on its own.
    - Such a term is read `internal: true` and never published under its own
      name (that still needs rule 3).
    - Its `confidence:` line gives its own rating. A `note:` says which
      calculation needs it and links the equation's trace, e.g. *term of
      Pload_calc (topics/load-power.md#load-powers-how-ir-170--211--212-and-the-grid-tab-pload-are-derived)*.
    - A community formula or a guessed equation doesn't qualify. Only an
      equation the analysis traced does.

21. **PV and load totals are always published** (current, owner decision
    2026-12). Every model's YAML has a PV trio and a load trio, read or
    calculated:

    | quantity | always | how |
    |---|---|---|
    | PV | `Ppv_calc`, `Epv_day_calc`, `Epv_all_calc` | always calculated: the sum of that model's PV string fields (`Ppv1` + `Ppv2` [+ `Ppv3`], `Epv1_day` + `Epv2_day` [+ `Epv3_day`], and the `_all` counters). Every string the model has is in the sum, and no other term |
    | load | `Pload`, `Eload_day`, `Eload_all`, or the `_calc` of each | read where that model serves the register at high or very high (rule 3); otherwise `Pload_calc`, `Eload_day_calc`, `Eload_all_calc`, built from the equation the analysis traced in that model's firmware (rules 19, 20) |

    - The PV sums are calculated even if a model serves a PV total, so both
      models have the same IDs (rule 5).
    - Each load entity is judged on its own: a model can read `Pload` and
      calculate `Eload_all_calc`, if only the power register passes.
    - If a load register doesn't pass and the analysis has traced no equation
      for it, don't guess one (rule 19). Leave the entity out and raise it under
      Open questions.
    - Names follow rule 7.
    - The 12000XP calculates all three load entities. The 18kPV reads them,
      and sums `Epv3_day` / `Epv3_all` (IR 30, 44-45, high by user override
      2026-12) into its PV energy.

    **Load on the two models.** IR 170 is low by user override on the 12000XP
    and high by user override on the 18kPV.
    - **12000XP:** the calculation takes the ID `Pload_calc`.
      `Pload_calc = Peps + max(0, Pinv − Prec + Ptouser − Ptogrid −
      Paccouple)`, from IR 24, 16, 17, 27, 26 and 153. All of these are very
      high, except IR 153, which is high.
    - **12000XP load energy:** `Eload = Einv − Erec + Etouser − Etogrid + Eeps −
      Eaccouple`, summed from the inverter's own counters. The `_day` set is
      IR 31, 32, 37, 36, 35 and 233, and the `_all` set is IR 46/47, 48/49,
      58/59, 56/57, 54/55 and 234/235. This replaces the ESP-side integration,
      so power and energy agree term for term. Because the sum subtracts
      counters, a 0.1 kWh step in one of them can lower it, and Home Assistant
      reads that as a meter reset. So the total keeps its last value unless the
      added counters fell too (the midnight roll or an energy clear). The comment notes that the
      counters accumulate only in some modes, so the sum can drift from the
      live load (e.g. in mode `0x19`).
    - **18kPV:** `Pload` reads IR 170 directly. The user override (2026-12)
      rates it high because the inverter integrates IR 170 into its own
      Consumption energy, so power and energy agree. It isn't the LCD's figure:
      the home page draws IR 114 + IR 24, which matches IR 170 only while AC
      couple is enabled. `Eload_day` / `Eload_all` read IR 171 and IR 172-173
      (high on their own: the LCD home page's Consumption Today / Total). That
      counter runs in every state, but skips half-second ticks at or below
      100 W, so it reads a little low for small loads.

## Icons

22. **Pick icons that fit** (current). Each entity gets an `mdi:` icon chosen
    for what it means, `device_class` or not: the web interface has no default
    icons. The exception is `device_class: battery` and `problem`, which get no
    `icon:`: Home Assistant's own changes with the state (the charge level, or OK
    / problem), and ours would replace it. Icons already in the YAMLs needn't be kept. Use the same icon for
    the same field in both YAMLs. `mdi:car-battery` is only for lead-acid
    fields (rule 8). An entity shares the icon of its family:
    - `mdi:solar-power`: PV telemetry, i.e. every string and total voltage,
      power and energy;
    - `mdi:solar-power-variant`: AC couple, readings and settings;
    - `mdi:solar-panel`: how the PV input is set up (*PV input mode*, *PV start
      voltage*);
    - `mdi:battery-arrow-up`: *PV charge priority*, which is about charging the
      battery (its times keep the clock icon);
    - `mdi:flash-alert`: the PV arc-fault switches;
    - `mdi:battery-arrow-up` / `mdi:battery-arrow-down`: battery charging /
      discharging, readings and limits;
    - `mdi:battery-alert-variant-outline`: the SOC and voltage where discharging
      ends or a warning starts;
    - `mdi:battery-charging-high`: AC charge;
    - `mdi:transmission-tower`: grid readings and settings, with `-off` for
      the trip limits (times keep the timer icon). For one direction the arrow
      shows where the energy goes, so the names read backwards, as in Home
      Assistant's energy dashboard: `-import` (into the tower) is our export to
      the grid, `-export` (out of the tower) our import from it. This is an
      owner decision, not a mistake to fix;
    - `mdi:power-plug-battery`: EPS; `mdi:engine`: generator;
      `mdi:home-lightning-bolt`: load;
    - `mdi:current-ac` / `mdi:current-dc`: inverter / rectifier output, and
      `mdi:current-dc` for the DC bus;
    - `mdi:alert-octagon` / `mdi:alert`: every fault / warning word and its
      list (rule 23); `mdi:battery-alert` / `mdi:battery-alert-variant-outline`:
      the battery's.

## Faults and warnings

23. **Fault and warning words are shown as a list of active codes** (current).
    This covers IR 60-61 `FaultCode` and IR 62-63 `WarningCode`. Each word is
    published as three entities:
    - **the raw word** under its analysis ID, as a `diagnostic` text sensor showing
      `0xHHHHLLLL`. A 32-bit word doesn't fit a float sensor exactly (above 2^24 it
      rounds), so this is text rather than rule 9's numeric sensor;
    - **`<ID>_human`**: a text sensor listing every set bit as its code, in bit
      order, separated by `, `, or `None` when no bit is set. Each code is the
      manual's: `E` plus three digits for faults, `W` for warnings, where the
      number is the bit (`W007` is bit 7). Each bit is shown according to its
      own rating on that model, from the doc's per-bit table (on the 18kPV, its
      `### 18kPV` table):

      | bit | shown as | example |
      |---|---|---|
      | rated high or very high | code and name (the HMI/LCD label, or the manual's wording when it's clearer) | `W003 Meter comm failure` |
      | anything else: medium, low, conflict, unnamed, or "reserved"/"rsvd" in any source we'd name it from | the code alone | `W007`, `W010` |

      A bit that means the same on two models has the same text on both, in
      plain words without screen abbreviations (*Bus voltage too high*, not
      *Vbus over range*). The internal communication faults are numbered in bit order
      (E000, E017, E018 and E031 are 1-4). E028 and E029 still differ between the
      12000XP and 18kPV: not reviewed yet.

    - **`<ID>_summary`**: one `binary_sensor`, `FaultCode_summary` or
      `WarningCode_summary` (*Fault codes summary* / *Warning codes summary*, rule 6), with
      `device_class: problem`. It's on when any bit of the 32-bit word is set,
      whether or not we know that bit's name, and unknown while the raw word is.

    There are no per-bit binary sensors for these words either (as rule 9).
    - A Home Assistant state holds at most 255 characters. If the list is
      longer, cut it at the last whole code and end it with `…`.
    - The `note:` says the names come from the doc's per-bit table.
    - **BMS words** (IR 99 `FaultCode_BMS`, IR 100 `WarningCode_BMS`): the
      analysis rates these only as whole words. Their bits are the battery's
      own CAN `0x359` protection and alarm flags, which depend on the battery,
      so there's no `_human` list. Each is published as its raw word under its
      analysis ID (`FaultCode_BMS`, `WarningCode_BMS`), as a `diagnostic`
      text sensor showing `0xNNNN`, like the words above. Each also gets a
      `problem` binary sensor, `FaultCode_BMS_summary` or
      `WarningCode_BMS_summary` (*Battery fault codes summary* / *Battery
      warning codes summary*), on when any bit is set.
    - Not every `problem` sensor is a `_summary`. One for a single flag bit
      (12000XP and 6000XP `AFCIFlag_ArcAlarm` *PV arc-fault alarm*) is a rule 13 bit
      entity, named for what it flags.

## The GridBOSS

24. **The GridBOSS shares only `core.yaml`** (current, owner decision 2026-12). It isn't an inverter, and
    most of its registers mean something else than on one.
    - Its groups are its own, `common/gridboss_*.yaml`, and no inverter may load them. Nor may it load an
      inverter's, `inverter_core.yaml` included.
    - **Each smart port is a sub-device**, like a battery pack. `gridboss_smart_port.yaml` is one port,
      included with `n` from 1 to 4, and the addresses are sums with `n`. IDs end in `_<n>`, unless the
      analysis has a field per port.
    - **What a port is used for comes from `dongle.yaml`** (`smart_port_<n>`), and picks the file with the
      settings: `gridboss_smart_load.yaml` or `gridboss_ac_couple.yaml`. HR 20 itself is only shown, as
      writing it also switches the port off and it has to match the wiring. *Mode differs from
      dongle.yaml* says when the two don't agree.
    - **What moves between firmware versions is read where that version has it**: IR 580-582 on IAAB-14 to -16,
      and IR 581-583 on IAAB-13, by HR 9's high byte. On any other version it's unknown.
    - **Never add an entity that writes** HR 110, 203, 205, 319, 320, 322, 2100 or 4097 up. They change the
      grid protection, restart the unit or alter its calibration.

## Which firmware has what

A register can move, change its unit or change its meaning in a firmware update. lxp-firmware lists each
change in
[by-firmware.md](https://github.com/jsharkey/lxp-firmware/blob/main/docs/wiring/ARM-UART5-dongle/generated/by-firmware.md),
and what to do depends on the kind:

- **It moved, or its unit changed:** pick the register or the scale by the version, so the entity means the
  same on all of them.
- **An older version has something else there, or a 0 that looks like a reading:** the entity is unknown there.
  `SOH` is an example.
- **An older version always reads 0, and 0 is also a normal value** (a power, an energy, an on/off state): leave
  it, and say so in a `note:`. The calculated load adds some of them up, so they can't be unknown.
- **A write does harm, or sets something else than its name says:** refuse it. Log why, publish `x` and run
  `refused_refresh`, which puts the real value back.
- **An older version doesn't have the register, or does nothing with it:** unknown, and a write is refused with
  `refuse_too_old`. The lambda and the write lambda both compare `id(hr009_internal).state >= (0x2A << 8)`, with the
  version from the data or a later one where the setting first does something; `dongle_data.py --esphome` checks
  that. A switch can't be unknown, so it's off. **Only poll a register that older versions answer**: a refused read
  repeats an error for ever. The 18kPV answers HR 225-499 on every version, but not HR 500 and up. Its newer settings
  are in `18kpv/18kpv_newer.yaml`.
- **A select has other options:** offer only what the inverter takes, with `common/select_list.h`. *Grid
  regulation profile* is an example. Its `optionsmap` holds places in the list rather than the register's
  numbers, so the lambda never returns `{}`.
- **A range follows the inverter's rating or its grid** (user decision 2026-12): the YAML has the widest range that rule 12
  allows, and the number's lambda narrows it to what this inverter takes, with `common/number_range.h`. The battery
  current limits and the grid voltage limits are examples. A register that the limit depends on needs an
  `hrNNN_internal` copy, and if it is read after the number, a change of it has to run `hold_refresh`.
- **Any other range or a default changed:** nothing. The inverter refuses what it can't take, and the read after the
  write shows what it kept.

The communication firmware is the high byte of HR 9 (`hr009_internal`), and the inverter (DSP) firmware the low
byte of HR 10 (`hr010_internal`). Until they are read, the entity is unknown and a write is refused. **A
`sensor`'s lambda has to return `NAN` for that, not `{}`**: ESPHome then publishes the register itself.

## Keeping up with the analysis

The YAMLs were last brought in line with lxp-firmware `main` at:

    analysis-base: 490bf03
    ahead of base: 439f4aa (the ranges that follow the rating and the grid),
                   60fbb87 (XR 60 FCAA-080B),
                   5400aa4 (only what the firmware change log found about our settings)

That is the commit whose `fields.md` and per-register docs the YAMLs match.
If later commits are applied out of turn, list them on an `ahead of base:` line
under it, so the next pass skips them.
Update the line in the same commit as the YAML change. For the next pass, start
from the delta rather than the whole map:

    git -C lxp-firmware fetch origin main
    git -C lxp-firmware log --oneline <base>..origin/main -- docs/wiring/ARM-UART5-dongle
    git -C lxp-firmware diff <base>..origin/main -- docs/wiring/ARM-UART5-dongle/fields.md

Check `fields.md` is current first (`python3 tools/dongle_fields.py --check` in
lxp-firmware). Then, per changed `fields.md` row: a rating crossing high (rule 3)
adds or removes an entity, a changed unit, scale or sign changes it, a changed
field name changes its ID (rule 5) and a changed description its `what:` line
(rule 4), and a changed home column changes its category (rule 11). A changed
label doesn't rename the entity: names are ours (rule 7c). If a change looks
like it needs a rename (the field's concept, scope or polarity changed), list
it and ask the owner before committing it. Edits to a doc's prose with
no change to its `fields.md` row normally need nothing, but read the commit
messages: an owner decision can land in prose first (`provenance.md`, User
overrides).

In `fields.md`, a unit, scale or decimals that differs by model reads
`%; 18kPV: kW`: the 12000XP's value, then each model that differs.

Fields rated high or very high that a model doesn't publish are in
[UNPUBLISHED.md](UNPUBLISHED.md), with the reason for each. Update it in the same commit.

## Open questions

- **12000XP SOH (IR 5 high byte):** rated very high with a lithium battery and
  medium otherwise. That's a rating per battery type, not per attribute, so
  rule 3 doesn't say which counts. `12000xp.yaml` keeps it, with a `note:`.
  Should a battery-type rating count at its lithium value, or should the field
  go (or get a lead-acid-style marking)?

- **6000XP lithium type (HR 0 bits 10-14):** the brand values are medium (2, 6,
  8) or in conflict (0, 1), so `6000xp.yaml` has a raw number, not a select.
- **6000XP fault and warning names:** IR 60-63 have no 6000XP per-bit table, so
  `FaultCode_human` / `WarningCode_human` list codes only.
- **Restore doesn't check our ranges:** `experimental_backup_restore` writes what the file has, past an
  entity's `min_value` and `max_value`. Seen on a real 12000XP with ceaa-0202 (2026-12): a backup with *Generator input
  power limit* (HR 177) at the default of 18000 W was restored without a warning, though the entity
  stops at 15000 W. Should a restore warn, refuse or clamp? Clamping means that a backup no longer
  restores to what it was, and a value over our range can be the inverter's own default, as here.
  `common/webui/restore/` has no ranges yet, so `tools/restore_data.py` would have to add them. Until
  then the Backup page says that ranges aren't checked. The right range can also depend on the
  firmware: before ceaa-07xx the inverter takes up to 18000 W here, and ceaa-07xx itself refuses
  more than 15000 W.

### Settled since the first draft

- **Grid connect delays hidden on the 12000XP and 6000XP** (2026-12, user override):
  HR 23/24 stay on the 18kPV only. Nothing in the 12000XP's `ceaa-0709` release uses them,
  though its DSP has a delay timer waiting for a value. The 6000XP's ccaa-xx12xx ignores
  them, and ccaa-xx15xx uses them only with grid selector (HR 0 bits 0-4) 3 or 4. Recheck
  on a newer 12000XP release (a `080a` beta has been reported).
- **6000XP CT settings added** (2026-12): *CT ratio* (HR 110 bits 5-6) and *Grid CT
  connection* (HR 226 bit 2) are high there now, from LCD setting 23.
- **Two 6000XP settings kept by user override** (2026-12): *Import from grid power limit*
  (HR 176) and *CT ratio* (HR 110 bits 5-6) are medium there on evidence, since EG4's general
  Monitor Center Overview stopped counting. The panel shows them and the 12000XP rates them high,
  but no 6000XP manual describes them. *System charge SOC / voltage limit* (HR 227, 228) needed the
  override too, until the EG4 Connect app raised them to high.
- **Second serial number removed** (2026-12, owner decision): IR 115-119 is the
  same RAM as the HR 2-6 *Serial number*, so it left all three models.
- **Export settings removed from the 12000XP** (2026-12, user override): HR 21
  bit 15 *Export to grid* and HR 103 *Export to grid limit* are rated low by
  user override on the 12000XP and 6000XP, and so is HR 110 bit 10 (hybrid
  mode), so none of them go in. The 6000XP never had them. The 18kPV keeps its
  two.
- **PV charge priority hidden on the 12000XP and 6000XP** (2026-12, user
  override): HR 75 and HR 201 act there only inside an AC First window (HR
  152-157), and send PV to the loads only with hybrid mode on. Otherwise newer
  firmware ignores them and older 6000XP firmware wastes the PV. This replaces
  the override that published HR 201 on the 6000XP. The 18kPV keeps the whole
  group (`supports_pv_charge_priority`).
- **Export sensors internal on the 12000XP and 6000XP** (2026-12, user
  override): `Ptogrid`, `Etogrid_day` and `Etogrid_all` (IR 26, 36, 56-57) are
  low by user override there, as they read 0 unless AC couple and HR 21 bit 15
  are both on. They stay `internal: true` as terms of the load totals (rule
  20). The 18kPV publishes them.
- **`_hex` debug sensors removed** (2026-12, owner decision): the 17
  `disabled_by_default` whole-register views (*HR 21 FuncEn (raw)* and so on)
  are gone from all three models, and rule 5 retires the suffix.
- **Per-pack battery entities removed** (2026-12, owner decision): the nine
  *Battery pack 1 …* entities (IR 5008-5026) left the 12000XP. They came back the same month as
  sub-devices on every model, by user override; see rule 3a.

- **Owner naming round** (2026-12): *Battery discharge cut-off …* became
  *Battery discharge on-grid / off-grid end …* (HR 100, 105, 125, 169) and
  *Battery discharge end voltage* (IR 84), *Battery lithium type* became
  *Battery protocol*, and *Neutral-ground bonding* became *Neutral-ground bond*.
  *Inverter clock* was removed: read every 5 minutes, it moved in jumps.

- **Cross-model naming pass** (2026-12, owner triage): the same register now
  reads the same on every model where the concept is the same. Applied: HR 21
  *PV isolation protection*, HR 101 *Battery charge current limit*, HR 144
  *Battery float voltage (lead-acid)*, HR 226 *Neutral-ground bonding*,
  *(raw)* on the IR 21/22 and 18kPV IR 144/145 debug codes, *Wi-Fi signal*,
  HR 0 battery type and HR 91 frequency options, the 18kPV HR 110 CT ratio
  options, and hex fallbacks in the IR 113 `_human` texts. HR 179 was left as
  it is. Our names now take precedence over analysis labels (rule 7c).
  Second round: HR 75 / HR 201 *PV charge priority stop SOC / voltage*, HR 99
  *Battery absorb voltage (lead-acid)*, HR 110 *Battery shared* and *PV
  off-grid without battery*, HR 198 *Generator charge current limit*, HR 103
  *Export to grid limit*, HR 176 *Grid input power limit*, HR 177 *Generator
  input power limit*, on every model that has them. Third round: IR 65/66
  *Temperature (T1)* / *(T2)*, IR 120 / 554 *DC bus positive / negative
  voltage*, HR 110 *CT ratio*, *Fan N …* with a space, and *enable* dropped
  from the HR 110 switches. Fourth round: IR 38/39 *DC bus 1/2 voltage*, the
  18kPV IR 64 / 108 *Temperature (T0)* / *(T3)*; options for HR 0 lead-acid
  capacity (*50 Ah* …, *Custom*), HR 20, HR 90 (*220/127 V*), HR 112 and HR
  113; hex fallback in the 18kPV `SetComposedPhase_human`; and icons matched
  across models (`mdi:engine` for the generator, `mdi:power-socket` for smart
  load, `mdi:account-supervisor` for HR 112, and so on), with
  `device_class: battery` dropped from the 18kPV smart-load SOC settings.
  Last, the 6000XP IR 113 `SingleOrThreePhase_human` shows *U*, *V*, *W* (not
  *P1*-*P3*), as on the other models.

- **6000XP load trio** (2026-12): the 6000XP's IR 170 matches the 12000XP's
  in 70/70 ARM-parity runs once each image gets its own DSP's version byte, so
  the 12000XP's equation is the 6000XP's too. Export energy (IR 36/56-57) is very
  high by parity, and the AC-couple terms (IR 153, 233, 234-235) are high by
  provisional user override. So `6000xp.yaml` has `Pload_calc`,
  `Eload_day_calc` and `Eload_all_calc`, as the 12000XP does.
- **12000XP AC charge P1-P3 end times** (HR 69/71/73) are now very high on both
  models, so they pass rule 3 as `datetime` ends.
- **IR 170 `Pload`:** on the 12000XP, retired by user override in favour of
  the firmware equation, published as `Pload_calc`. On the 18kPV, published
  directly by user override, with `Eload` from IR 171-173 (rule 21).
- **Apply order:** the order the user changed things in the UI. A register
  changed again moves to the end (rule 15).
- **Refused edits:** reported as `7 of 8 edits applied at …; HR123, HR456
  rejected` (rule 15).
- **18kPV load power and energy:** built from the firmware's IR 170 branches
  (rule 21). IR 123 and IR 114 are allowed in as terms of the traced equation
  (rule 20).
- **Lead-acid marking:** the name suffix is ` (lead-acid)` (rule 8).
- **BMS fault and warning words:** raw words `FaultCode_BMS` /
  `WarningCode_BMS` as `0xNNNN` text, plus `FaultCode_BMS_summary` /
  `WarningCode_BMS_summary` problem sensors (rule 23).
- **Raw and decoded names:** undecoded views are tagged ` (raw)`, decoded
  views keep the plain name, and the problem sensors are `<ID>_summary`,
  named *<raw name without the tag> summary* (rule 6, owner decision
  2026-12).
- **Internal register copies:** `hrNNN_internal`, not `_raw` (rule 5, owner
  decision 2026-12).
- **IR 0 helpers:** `State_code` becomes `State` (rule 9).
- **Power and energy names:** one friendly name per family, `inv`
  *Inverter*, `rec` *Rectifier*, `touser` *Import from grid*, `togrid`
  *Export to grid*, `charge` *Battery charge*, `chg` *Battery charged*,
  `dischg` *Battery discharged*, `eps` *EPS*, `gen` *Generator* (rule 7,
  owner decision 2026-12).
- **18kPV PV3 energy:** IR 30 / 44-45 `Epv3` raised to high by user override
  (2026-12), so `Epv_day_calc` / `Epv_all_calc` sum all three strings.
- **PV and load totals:** every model has `Ppv_calc` / `Epv_day_calc` /
  `Epv_all_calc`, and the load trio read or as `_calc` from the traced
  equation (rule 21, owner decision 2026-12).
- **18kPV IR 0 code texts:** all 15 codes the unit sends are named (2026-12, user
  override to high, backed by the DSP trace). `0x60` appears in no document, so
  its text is ours. The 12000XP's `0x11` and `0x19` are never sent there.
- **IR 0 mode parts:** not published. Status codes stay `State` plus
  `State_human`, with no bit decoding (rule 9, owner decision 2026-12).
- **18kPV HR 177 range:** the factory accepts any word, so there is no firmware
  maximum to use. It is writable, 0-21.6 kW, the manual's generator-input limit
  (rule 12, owner decision 2026-12).
- **Consistency pass over the names** (2026-12, owner decision): the names in rule 7b
  and the fault texts in rule 23 are the result; older names in the entries above are
  history. Also settled there: 18kPV IR 170 is *Load power without EPS*, *EPS* is used rather than
  *off-grid* for the backup output, and *Clear PV arc fault* is a button. It clears its
  own bit after 30 s, as the 18kPV would keep it set until a restart.
- **18kPV *AC charge timing*** (2026-12, owner decision): one select for HR 120 bits 1-3. It takes the place
  of the switch *AC charge wait for start threshold*, which had no room for the third choice that FAAB-20xx added.
- **HR 203 option names** (2026-12, owner decision): the *Grid regulation profile* options
  spell out the firmware's names and add the place (*California Rule 21*, not
  *USA(rule21)*). The places are general knowledge, not from the firmware.
- **18kPV HR 59 is a select** (2026-12): the mode values were traced in the 18kPV's DSP.
  Value 3 has no option, as the DSP has no code for it.
- **18kPV fields with a medium unit:** settled in the analysis (lxp-firmware
  `27c5494`, `e745dde`): the 18kPV LCD Menu Map glossary and the Monitor Center
  rule (owner decision 2026-12) lift those units to high or very high, so IR
  16/17, 38/39, 81-84, 97-102, 106/107, 120-122 and 127-138 are back in
  `18kpv.yaml`. Fields whose unit or values the analysis still rates medium
  (18kPV HR 20 values, HR 63 and HR 176 units; 12000XP HR 66 unit) stay out.
