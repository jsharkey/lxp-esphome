# High-rated fields that aren't published

Rule 3 of [MAPPING.md](MAPPING.md) lets a field into Home Assistant when a model rates it high or very
high.  These pass and still aren't there, or not under that name.  lxp-firmware prints the list:

```bash
python3 tools/dongle_data.py --esphome ../lxp-esphome
```

A *rated high but isn't published* line that isn't explained here is new and needs a decision.  Last
checked against lxp-firmware `10ce754`.

## Waiting for the owner

Nothing is wrong with these ratings.  Each would add an entity, and most need a choice first.

| field | register | models | what to settle |
|---|---|---|---|
| `SystemChargeSOCLimit` | HR 227 | 18kPV | Exists on the others as *System charge SOC limit*, 10-101 %. The 18kPV's firmware accepts up to 255; EG4's site and app offer 10-101 |
| `SystemChargeVoltLimit` | HR 228 | 18kPV | Exists on the others as *System charge voltage limit*, with the same 40-59.5 V |
| `wCT_PowerOffset` | HR 119 | 18kPV | Exists on the others as *CT power offset*, −199 to 199 W. The 18kPV accepts any number; EG4's site and app offer ±1000 W. Its default is −400 |
| `MaxGridInputPower` | HR 176 | 18kPV | Exists on the others as *Import from grid power limit*. The 18kPV accepts any number, and its default 65535 means no limit |
| `PVInputModel` | HR 20 | 18kPV | Exists on the others as *PV input mode*. The 18kPV has its own eight options, already in `18kpv.yaml` |
| `ACInputType` | IR 77 bit 0 | 18kPV | Exists on the others as *AC input source* |
| `QuickChargeEnable` | HR 233 bit 0 | 18kPV | New: starts a quick charge. How long is HR 234, whose unit is only medium |
| `LithiumType` | HR 0 bits 10-14 | 18kPV | *Battery protocol* on the 12000XP. The names of the codes are only medium on the 18kPV |
| `MeterBrand` | HR 1 bits 1-2 | 18kPV | New: the brand of the grid meter |
| `ClearFunction` | HR 114 | 18kPV | New: a command that clears the parallel system's fault code |
| `EpsRetryCountdown` | IR 175 | 18kPV | New: seconds until the EPS output retries after an overload |
| `BatStatus2_BMS` | IR 87 | 12000XP, 6000XP | New: whether the battery allows charging and discharging, or asks for a charge |
| `BatParallelNum` | IR 96 | 12000XP, 6000XP | New: how many battery packs the BMS reports |
| `Peps_port` | IR 211 | 12000XP, 6000XP | New: power out of the EPS port. Close to *EPS power* (IR 24) |
| `Pgrid_side` | IR 212 | 12000XP, 6000XP | New: the load on the grid side, without smart load and EPS |
| `ACCoupleFlow` | IR 77 bit 1 | 12000XP | New, but it only says that *AC couple active* is on and IR 153 isn't 0. Leave it out, like bit 3 (rule 4a) |

## Left out on purpose

| field | register | models | why |
|---|---|---|---|
| `ComAddr` | HR 15 | 18kPV | Changing it cuts the dongle off (rule 3b) |
| `SerialNumber` | IR 115 | all | The same serial number as HR 2-6 |
| `GenVoltMirror` | IR 13 | 12000XP, 6000XP | The same RAM as `GenVolt`, IR 121 (rule 4a) |
| `BatCapacityMirror` | HR 204 | 12000XP, 6000XP | Repeats `BatteryCapacity`, HR 147 (rule 4a) |
| `ACCoupleActive` | IR 77 bit 2 | 18kPV | Repeats the *AC couple* switch, HR 179 bit 11 (rule 4a) |
| `GridDefaultSel` | HR 0 bits 0-4 | 18kPV | *Grid regulation profile* (HR 203) sets it |
| `PowerRatingCode`, `ModelHigh_b3` | HR 0 bits 5-7, HR 1 bit 3 | 12000XP, 18kPV | Factory settings, seen as part of *Model* |
| `SlaveVer` | HR 9 low byte | 6000XP | The redundant CPU's version, left out of *Firmware version* |

## Published another way

| field | register | published as |
|---|---|---|
| `ModelLow`, `ModelHigh` | HR 0, HR 1 | *Model* |
| `FWCode`, `ComVer`, `CntlVer` | HR 7-10 | *Firmware version* |
| `Time_*` | HR 12-14 | Only written, by the clock sync and *Force sync time* |
| `…Hour`, `…Minute` | HR 68-73, 76-81, 84-89, 152-157, 209-212 | One time entity for each pair (rule 14) |
| `ResetSetting_InvReboot`, `ResetSetting_AlltoDefault` | HR 11 bits 7 and 1 | *Restart inverter*, *Reset all settings to default* |
| `AFCIAlarmClr` | HR 179 bit 2 | *Clear PV arc fault* |
| `Pack…` | IR 5000-5119 | The battery packs' own devices (rule 3a) |
