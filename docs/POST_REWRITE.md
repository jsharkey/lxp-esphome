# After the rewrite

In 2026-12 the shared files were laid out again by subject ([MAPPING.md](MAPPING.md) rule 4a), with
every published name, icon, ID and range kept as it was.  This is what we noticed on the way and left
alone.  Take an item off when it's settled.

## Names and categories

| What | Where | Question |
|---|---|---|
| `ParallelNum`, `SingleOrThreePhase_human` | `parallel.yaml` | `diagnostic` on the 12000XP, normal on the others.  Rule 11 may give one answer for all |
| `RSDDisable` | each `_only.yaml` | *RSD enable* on the 12000XP, *RSD function* on the 6000XP, *RSD disable* on the 18kPV.  Perhaps on purpose, as the bit may not work the same way |
| `AFCIPollEn` | `grid.yaml` | It is *Meter or CT*, nothing to do with AFCI |
| `FunctionEn1_b7`, `FunctionEn1_b14`, `FunctionEn1_b15` | `inverter_core.yaml`, `battery_setup.yaml` | They are *Buzzer*, *Green function* and *Battery ECO*, but the IDs don't say so |
| *AC charge based on* | each `_only.yaml` | `stSysEnable_ACChargeType` on the 12000XP and 6000XP, `ACChgOperatingMode` on the 18kPV, where the first ID is another switch |

A new ID doesn't matter to Home Assistant, but does to anyone's own YAML that uses it.  A new name
makes a new entity.

## Still one copy per model

`SetSystemType`, `SetComposedPhase`, `stSysEnable_ACChargeType` and `RSDDisable` are nearly the same
on the 12000XP and 6000XP, and are in both `_only.yaml` files.  The 18kPV uses the same IDs for
something else, or for the same thing with another name.  They could be shared once that is settled.

## Before another model

- **Voltage limits.** Many battery voltage limits in the groups that every model loads are written in
  place, for a 48 V battery: `SystemChargeVoltLimit`, `EqualizationVolt`, `BatLowVoltage`,
  `VbatStartDerating` and the lower ends in `discharge.yaml`.  So is `StartPVVolt` in `pv.yaml`.  A
  model with a high-voltage battery, such as the XR 60, needs them as substitutions first (rule 4a).
- **`webui.yaml`** expects an inverter: its overview needs the battery and PV sensors, so a device
  with neither has to set `web_interface: false` for now.
- **`core.yaml`** builds with every group left out.  Keep it so.

## In lxp-firmware

- The comments here (`what:`) are copies of the analysis's descriptions.  Some have been reworded
  there since.  A pass to copy them again would change comments only.
- These fields' topics look taken from a neighbouring register: `wCT_PowerOffset`
  (`discharge-limits`), `AFCIPollEn` (`identity`), `SOCLowLimitForEPSDischg` (`reactive-power`) and
  `ACFirstActive` (`generator`).

## Settings that no longer do anything

For anyone who set one of these in their own `dongle.yaml`.  They hid or showed entities that a model
now loads or leaves out as a group:

- `GridType_internal`, `GridRegulation_internal`, `ConnectTime_internal`, `ReconnectTime_internal`
  and `<id>_internal` for the rest of the connect window and trip table (HR 25-53).  To hide them all
  on the 18kPV, set `supports_grid_protection: false`.  Setting it to `true` on the 12000XP or 6000XP
  shows settings that do nothing there.
- `supports_pv_charge_priority` still works, but now adds or leaves out the entities instead of
  showing or hiding them.
- `SystemChargeSOCLimit_internal`, `SystemChargeVoltLimit_internal`, `wCT_PowerOffset_internal`,
  `PVInputModel_internal`, `ACInputType_internal` and `ACInputType_human_internal`: every model
  publishes these now.
