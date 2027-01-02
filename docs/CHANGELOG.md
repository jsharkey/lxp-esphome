# Changelog

What changed in each version of the firmware, newest first.  Your version is at the bottom of the web
interface, in Home Assistant's device info and in the log.  Dates are when the version reached `main`, in UTC.

⚠️ marks a change that you may have to act on, such as an entity that was removed or replaced.
Versions like FAAB-20xx are the inverter's own firmware, shown in *Firmware version*.

## 1.26 (2027-01-02)

From comparing all the inverter firmware we have, by running it in an emulator.  Not tried on a real inverter.

* ⚠️ 6000XP on ccaa-xx0Dxx: *System charge voltage limit* can't be changed any more, as on ccaa-xx10xx.  That firmware stores 54.0 V
  as 2.8 V, and a lithium battery should then stop charging until the inverter restarts.
* ⚠️ 18kPV on FAAB-1Exx to -20xx: *Forced discharge end voltage* and *PV charge priority end voltage* can't be changed any more.  On that
  firmware the discharge never stops at the voltage, and the charging never starts.  Go by SOC, or update to FAAB-21xx or newer.
* The experimental backup and restore leaves these out too on that firmware, and *System charge voltage limit* on a 12000XP
  before ceaa-07xx.
* ⚠️ XR 60: on FCAA-0808 and -0809, *Forced discharge power limit* limits the battery all day.  Update the inverter firmware to 0B too.
* XR 60: 1.19 said that the update to FCAA-08xx resets *AC couple end voltage* to 113 V.  That was wrong: it keeps your value.
* ⚠️ Some updates and restarts reset a setting: *Busbar current rating* on the GridBOSS, the generator times on the
  [18kPV](DETAILS.md#eg4-18kpv), and the system charge limits on the 12000XP and 6000XP.  [Details](DETAILS.md) has each.

## 1.25 (2027-01-02)

* All models: an experimental [firmware update](DETAILS.md#firmware-update), as an *Update* tab in the web interface.  It takes one of the maker's
  `.hex` firmware files for the inverter's ARM or DSP, checks that it's for your model and fits what the inverter has, and installs it.  Off unless
  you set `experimental_firmware_update: true`.  On the 12000XP, 6000XP and 18kPV it also takes EG4's `.bin` files for
  [batteries](DETAILS.md#battery-firmware), which the inverter passes on to the battery that it's connected to.  ⚠️ It has only been tried in emulation, never on a real unit, and a failed update can leave the
  inverter or battery out of service until the maker repairs it.

## 1.24 (2027-01-02)

Fixes to the experimental [backup and restore](DETAILS.md#backup-and-restore), found by [testing it](DETAILS.md#how-it-was-tested) on
emulated inverters that run the factory's own firmware.  Backups made before are fine.

* ⚠️ 18kPV set to *Grid nominal voltage* 208 V: a restore could leave grid protection voltages, such as *Grid trip over-voltage 2 (HV2)*,
  at other values than in the backup.  Restoring *EPS nominal voltage* resets them, and it came after them.  Now it goes before.  If you
  have restored one, compare it with the same backup again.
* 18kPV: a setting that the inverter only takes in standby, *PV off-grid without battery*, no longer keeps *Zero export*, *Battery
  shared*, *CT ratio* and others in the same register from being restored with it.
* 18kPV and XR 60: *Parallel system type* is now restored in the first stage, before the battery type.  Both are refused outside standby, and the
  restart after the battery type ends standby.  The page now also says that a restart does that.
* 18kPV from App 0x2A: a restore could stop at *Battery discharge off-grid end voltage* or *end SOC*, which can't be above any of the *Forced discharge*
  ends there.  Those are now in the same group and written in an order that the inverter takes, as are the AC charge voltages with
  *Battery discharge recovery margin voltage*.
* 18kPV: *Not restored* no longer lists dozens of numbers that aren't registers.
* 18kPV and XR 60: no more wrong warning that *Battery discharge start import power* doesn't fit with HR 117.
* 18kPV and XR 60: a few more settings that changed their meaning between firmware versions, such as *Export to grid power limit*, are left
  out when the backup is from the other side of that change.

## 1.23 (2026-12-30)

* All models with the experimental [backup and restore](DETAILS.md#backup-and-restore): the *Backup* tab now says, before you write anything,
  that a restore doesn't check values against the ranges that you're held to when you change a setting by hand.  The restore itself
  works as before.  It has now been tried on a real 12000XP (ceaa-0202), where the backup and the restore of a few settings worked.

## 1.22 (2026-12-30)

* All models: the tabs and topics of the web interface can be clicked right away.  While the page was still loading they flickered,
  and most clicks did nothing.  All topics now show from the start, instead of one by one, and a page opened at a topic stays on it.

## 1.21 (2026-12-30)

* All models: three new diagnostic entities about the board that runs this firmware.  *Board firmware version* is the version of this
  project (*Firmware version* is still the inverter's own), *Board boot time* is when the board last started, and *Board free memory* is
  how much of its internal memory is free.  In the web interface they are under System > Device.
  *Board boot time* stays unknown until the board has the time from a time server.

## 1.20 (2026-12-30)

* All models: an experimental [backup and restore](DETAILS.md#backup-and-restore), as a *Backup* tab in the web interface.  It saves every
  register to a file, and shows what differs between a file and the inverter.  On all but the GridBOSS it can also write back the settings
  you tick, a stage at a time in the order that the inverter needs.  Off unless you set `experimental_backup_restore: true`.  Not
  tried on a real inverter.

## 1.19 (2026-12-29)

* XR 60: fixed the battery packs on inverter firmware FCAA-08xx (such as FCAA-080B), where they would have been mixed up or
  missing.  With more than four packs, a pack whose ID isn't like `Battery_ID_05` stays unknown there.  Not tried on a real inverter.
* XR 60: [what an update to FCAA-08xx changes](DETAILS.md#fcaa-08xx).  (This said that it resets *AC couple end voltage*; it doesn't.)

## 1.18 (2026-12-28)

* 12000XP with firmware ceaa-07xx only: an experimental [arc-fault guard](DETAILS.md#arc-fault-guard).  On that firmware, changing
  *AC couple*, *Smart load*, *Generator boost* or *RSD enable* turns *PV arc-fault protection* off.  The guard refuses the
  change instead.  Off unless you set `experimental_arc_fault_guard: true`.  Not tried on a real inverter.

## 1.17 (2026-12-28)

* ⚠️ *Battery SOC* and *Battery voltage* are unknown while the inverter reports that it lost the battery (W000), and until
  the first reading after the dongle starts.  Before, they kept the last value or went to 0.  Check automations that use them.
  [Details](DETAILS.md#when-the-battery-stops-answering), with the battery brands whose loss isn't reported.

## 1.16 (2026-12-28)

* Fixed: *Load power* and the other calculated sensors could show the previous poll's values, up to a whole
  `telemetry_interval` late.  They now update when the last register they need arrives, and the battery packs'
  entities at the end of their scan ([#28](https://github.com/jsharkey/lxp-esphome/issues/28)).

## 1.15 (2026-12-28)

* 18kPV: an experimental [off-grid simulation](DETAILS.md#off-grid-simulation), to test the rest of your system as if
  the grid were down.  Off unless you set `experimental_offgrid_simulation: true`.  Not tried on a real inverter.
* Support for the LilyGo T-CAN485 board, with `hardware: lilygo-t-can485`.  It reached `main` shortly before 1.15, so
  some builds that say 1.14 have it too.

## 1.14 (2026-12-28)

* ⚠️ GridBOSS: removed *Smart load based on*.  Its register can't be read, so it showed a wrong value, and changing it
  for one port could overwrite the other ports and the busbar protection.
* 6000XP: fixed *Battery charge current maximum* and *Battery discharge current maximum*, which read ten times too high
  on firmware 0A and 0B.
* 18kPV: *Parallel system type* now shows *2 x 208 master* from FAAB-16xx, where it was blank.
* 18kPV and XR 60: *AC charge start SOC* starts at 5 %.  XR 60: *Generator cool-down time* starts at 0.4 min.  The
  inverter replaces lower values when it restarts.

## 1.13 (2026-12-28)

* 18kPV:
  * *Weekly schedule*, from FAAB-21xx: AC charge, PV charge priority, forced discharge and peak-shaving for each day of
    the week, edited a day at a time.
  * *Grid meter brand*, *Meter port use*, and the rating and direction of a WattNode meter's CTs.
  * *Over-frequency derating*, *AC charge sporadic*, *EPS overload retry countdown*, *Clear parallel fault* and
    *Run trace (raw)*.
* 18kPV and XR 60: *Import from grid power limit*, *Neutral detection*, *GridBOSS*, *Battery protocol (raw)* and
  *AC couple power present*.
* XR 60: *Grid nominal voltage* and *Inverter power factor*.
* 12000XP: *AC couple power present*.
* 12000XP and 6000XP: *Fault history*, *Warning history*, the latest entry of each, *EPS port power* and
  *Load power grid side*.
* 12000XP, 6000XP and 18kPV: *Battery packs in parallel*.  6000XP: also *Battery packs in parallel (no communication)*.
* GridBOSS: *Busbar current rating*, *Grid nominal frequency*, *Smart load shedding order* and
  *Reset all settings to default*.

## 1.12 (2026-12-27)

* 6000XP: *Fan 1 slope* and *Fan 2 slope*.

## 1.11 (2026-12-27)

* The ranges of settings follow your inverter, once it has been read: the battery current and power limits its power
  rating, and on the 18kPV the grid voltage limits its grid type.  From FAAB-23xx the grid connect frequencies do too.
* 6000XP: with the larger ratings, the battery and AC charge current limits and *Import from grid power limit* go
  higher than before.

## 1.10 (2026-12-27)

* 12000XP and XR 60: start and end times for *Generator P1* and *P2*.
* XR 60: *Quick charge* and *Quick charge time*.
* 6000XP: *Battery discharge allowed* and *Battery requests charge*.
* 18kPV and XR 60: *Quick charge time* starts at 1 minute, as the inverter refuses 0.

## 1.09 (2026-12-27)

* 12000XP, 18kPV and XR 60: *Battery charge allowed*, *Battery discharge allowed* and *Battery requests charge*.

## 1.08 (2026-12-27)

* ⚠️ 18kPV: the select *AC charge timing* replaces the switches *AC charge wait for start threshold* and *AC charge in
  time windows from start threshold*.  For the first, on is now *Start threshold* and off is *Time windows*; for the
  second, on is *Time windows and start threshold*, from FAAB-20xx.  Automations that use the switches need changing.
  This reached `main` shortly before 1.08, so some builds that say 1.07 have it too.
* 18kPV and XR 60: *Export PV only*.
* 18kPV: *Soft start* and *Soft start rate*.
* XR 60: *Off-grid mode*.

## 1.07 (2026-12-27)

* 18kPV, each only on inverter firmware that has it:
  * Power, SOC and voltage limits of their own for windows P2 and P3 of AC charge, PV charge priority and forced
    discharge.
  * Time windows for the generator, off-grid mode and smart load.
  * *Off-grid mode*, *Export to grid power limit maximum*, *Quick charge*, *Battery backup charge* and *AC charge in
    time windows from start threshold*.
  * *Smart load power* and the two battery discharge recovery margins.
* 18kPV, 12000XP and 6000XP: *Quick charge time* and *Quick charge time left*.

## 1.06 (2026-12-27)

* Fixed: changing a setting that shares a register with others could undo a recent change made by the inverter, on its
  screen or in EG4's app.  The register is now read first, and only that setting's bits change.

## 1.05 (2026-12-27)

* ⚠️ 18kPV: *Grid regulation profile* and *Grid nominal voltage* list only what your inverter takes.  *Regulation 1* to
  *6* are gone, as they load limits for a 60 Hz grid on a 50 Hz inverter.  New England is new.
* 18kPV: the CT ratios 4000:1 and 6000:1.
* The dongle drops its connection to Home Assistant once if these lists change after it connected, so that Home
  Assistant asks for them again.

## 1.04 (2026-12-27)

* Registers that move, or change unit or meaning, between inverter firmware versions are read the way your version has
  them.  Where a version has something else there, the entity is unknown.  [DETAILS.md](DETAILS.md) lists what differs
  for each model.
* Writes that would do harm are refused: *System charge voltage limit* on the 12000XP before ceaa-07xx and on 6000XP
  ccaa-xx10xx, and on the 18kPV grid standards whose number means another one on your firmware.
* GridBOSS: battery SOC, battery voltage and PV power also show on IAAB-13 to IAAB-15, not only on IAAB-16.
* Fixed: 18kPV *Over-current count* showed a wrong value until the firmware version was read.

## 1.03 (2026-12-26)

* 18kPV: fixed *Over-current count* on FAAB-26xx and newer, where it showed a battery temperature.

## 1.02 (2026-12-23)

* The first version with a number.  Earlier builds don't show one.
