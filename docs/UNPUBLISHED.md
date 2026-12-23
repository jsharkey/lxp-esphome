# High-rated fields that aren't published

Rule 3 of [MAPPING.md](MAPPING.md) lets a field into Home Assistant when a model rates it high or very
high.  These pass and still aren't there, or not under that name.  lxp-firmware prints the list:

```bash
python3 tools/dongle_data.py --esphome ../lxp-esphome
```

A *rated high but isn't published* line that isn't explained here is new and needs a decision.  Last
checked against lxp-firmware `3e9bf82`.

## Waiting for the owner

Nothing is wrong with these ratings.  Each would add an entity, and most need a choice first.

| field | register | models | what to settle |
|---|---|---|---|
| `MaxGridInputPower` | HR 176 | 18kPV, XR 60 | Exists on the 12000XP and 6000XP as *Import from grid power limit*. These two accept any number, and their default 65535 means no limit |
| `QuickChargeEnable` | HR 233 bit 0 | 18kPV, XR 60 | New: starts a quick charge. How long is HR 234, whose unit is only medium |
| `GridType` | HR 205 | XR 60 | *Grid nominal voltage* on the 18kPV. It takes 0, 1, 3 and 4 here, and the rest of the grid protection group isn't proven, so it needs a place of its own |
| `GridBossEnable` | HR 226 bit 10 | XR 60 | New: says that a GridBOSS is connected. Best decided with the GridBOSS |
| `FuncEn_NeutralDetectEn` | HR 21 bit 5 | XR 60 | New: neutral detection |
| `GenT…Hour`, `GenT…Minute` | HR 256-259 | XR 60 | New: two time windows for the generator |
| `PF` | IR 19 | XR 60 | New: power factor |
| `LithiumType` | HR 0 bits 10-14 | 18kPV | *Battery protocol* on the 12000XP. The names of the codes are only medium on the 18kPV |
| `MeterBrand` | HR 1 bits 1-2 | 18kPV | New: the brand of the grid meter |
| `ClearFunction` | HR 114 | 18kPV | New: a command that clears the parallel system's fault code |
| `EpsRetryCountdown` | IR 175 | 18kPV | New: seconds until the EPS output retries after an overload |
| `BatStatus2_BMS` | IR 87 | 12000XP, 6000XP | New: whether the battery allows charging and discharging, or asks for a charge |
| `BatParallelNum` | IR 96 | 12000XP, 6000XP | New: how many battery packs the BMS reports |
| `Peps_port` | IR 211 | 12000XP, 6000XP | New: power out of the EPS port. Close to *EPS power* (IR 24) |
| `Pgrid_side` | IR 212 | 12000XP, 6000XP | New: the load on the grid side, without smart load and EPS |
| `ACCoupleFlow` | IR 77 bit 1 | 12000XP, XR 60 | New, but it only says that *AC couple active* is on and IR 153 isn't 0. Leave it out, like bit 3 (rule 4a) |
| `BusbarRating` | HR 321 | GridBOSS | New: the busbar's rating, 50-5000 A. It decides when the unit trips, so a wrong value matters |
| `ShedPriority` | HR 2103 | GridBOSS | New: the order in which smart loads are shed. IAAB-16 only |
| `GridFrequency` | HR 318 | GridBOSS | New: the nominal grid frequency. The grid protection isn't proven here, and this belongs with it |
| `ResetSetting_AlltoDefault` | HR 11 bit 1 | GridBOSS | *Reset all settings to default* on the inverters. Here it would set every smart port to unused, which switches them off |

## Left out on purpose

| field | register | models | why |
|---|---|---|---|
| `GridVoltLimit…Time`, `GridFreqLimit…Time`, `TriptimeUnit` | HR 31-53, 179 bit 5 | GridBOSS | The trip times of the grid protection. Its voltage and frequency limits are only medium |
| `SmartPort1Mode` to `4` | HR 20 | GridBOSS | Shown as *Mode* on each port, never written (rule 24) |
| `SmartPortMode_input`, `SmartPortMode_alias`, `BusbarRating_alias` | IR 131, HR 2002, HR 2099 | GridBOSS | Repeat HR 20 and HR 321 |
| `Fpll` | IR 128 | GridBOSS | What its own sampling is locked to. Never 0, so it looks like a grid that isn't there. IR 129 and 130 are the real ones |
| `SmartLoadBySOCVolt`, `SmartLoadByTimeAndSOCVolt` | HR 2101 bits 1-8 | GridBOSS | Together they are *Smart load based on* on each port |
| `SmartLoadT…`, `ACCoupleT…` | HR 270-317 | GridBOSS | There as times, one per hour and minute pair (rule 14) |
| `ComAddr` | HR 15 | 18kPV | Changing it cuts the dongle off (rule 3b) |
| `SerialNumber` | IR 115 | all | The same serial number as HR 2-6 |
| `GenVoltMirror` | IR 13 | 12000XP, 6000XP | The same RAM as `GenVolt`, IR 121 (rule 4a) |
| `BatCapacityMirror` | HR 204 | 12000XP, 6000XP | Repeats `BatteryCapacity`, HR 147 (rule 4a) |
| `ACCoupleActive` | IR 77 bit 2 | 18kPV | Repeats the *AC couple* switch, HR 179 bit 11 (rule 4a) |
| `GridDefaultSel` | HR 0 bits 0-4 | 18kPV | *Grid regulation profile* (HR 203) sets it |
| `PowerRatingCode`, `ModelHigh_b3` | HR 0 bits 5-7, HR 1 bit 3 | 12000XP, 18kPV, XR 60 | Factory settings, seen as part of *Model* |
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
