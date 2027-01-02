# Working in this repo

For every agent and human here.

* **After editing any YAML, always run `python3 tools/check_writes.py`**, and fix what it finds
  before you commit.  Every write to the inverter has to go through the `write_holding` script in
  `common/core.yaml`, or `write_holding_bits` for a register that holds more than one setting, or
  `write_holding_multi` for a block that the inverter takes only whole, because
  that is where `settings_read_only` is enforced.  An entity that writes any other way would change settings on an inverter that its owner made read-only.  The
  easy one to miss is a `number` or `select` with no `write_lambda`: it builds and works, but
  ESPHome writes the register itself.
* **Then run `python3 tools/entities.py`** (it needs ESPHome and PyYAML).  It fails if a published
  entity's name, icon or range is no longer what `docs/entities.yaml` records.  Home Assistant knows an
  entity by its name, so a changed one loses its history.  Use `--update` only for a change
  that was asked for.
* **After editing `common/offgrid_simulation.h`, run `python3 tools/test_offgrid_simulation.py`** (it needs g++).  It cuts the
  power at every step and checks that the inverter always gets its setting back.  Then run
  `python3 tools/test_offgrid_on_bench.py ../lxp-firmware`, which lets it make an emulated 18kPV leave a good grid and return (1 to 2 minutes; it
  needs the private factory images in lxp-firmware's `reference/` or in lxp-factory).  If you can't run that one, say so.
* **After adding, removing or changing an entity that writes a setting, run `python3 tools/restore_data.py ../lxp-firmware`** (it needs
  PyYAML and a checkout of lxp-firmware) and commit what it changes in `common/webui/restore/`.  After that, or after editing
  `common/webui/backup.js`, run `node tools/test_backup.mjs`.  If you have the factory images (`../lxp-factory`), also run
  `node tools/test_backup_bench.mjs` for `18kpv`, `12000xp` and `6000xp`, which restores a backup on the emulated inverters.
* **After editing `common/webui/update.js` or `common/components/lxp_updater/`, run `node tools/test_update.mjs` and
  `python3 tools/test_updater.py`** (it needs g++).  The page and the dongle check the same things, so change both.  For more than wording, also run `make test-dongle-upgrade` in lxp-firmware.  Never commit a firmware
  file of the maker's, or part of one: `common/webui/update/known.json` has only checksums, which `tools/known_firmware.mjs` makes.
* **Raise the version with every change to the firmware**: `project: version:` in `common/core.yaml`, by 0.01
  (1.02, 1.03, ... 1.10), in the same commit or pull request.  Once per pull request is enough, however many commits it
  has.  Check `main` again just before merging: if it already has your number, take the next one.  A change
  that isn't in the firmware, such as to the docs, `tools/` or comments, doesn't count.  The version is how
  someone with a problem can tell us what they are running.
* **Whenever you raise the version, add it to [docs/CHANGELOG.md](docs/CHANGELOG.md)** in the same commit or pull request:
  a new section at the top, `## 1.17 (YYYY-MM-DD)`, with the UTC date.  Write it for someone who runs the firmware: what they will
  notice, on which models, with entity names as Home Assistant shows them.  Mark with ⚠️ whatever they may have to act on, such as an entity
  that was renamed, removed or replaced.  Leave out changes that aren't in the firmware.  If you take the next number because `main`
  already has yours, change the heading too, and keep the other version's section.
* [docs/MAPPING.md](docs/MAPPING.md) has the rules for how registers become entities (rule 12 is
  the one on writes), and [docs/DETAILS.md](docs/DETAILS.md) how the files are laid out.
