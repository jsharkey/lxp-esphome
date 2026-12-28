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
  power at every step and checks that the inverter always gets its setting back.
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
* **A new setting goes in `dongle.yaml.example`, and its default in `common/`.**  Users build their own copy,
  `dongle.yaml`, which git ignores and an update doesn't change, so an older copy has to keep building without the
  new setting.  For the same reason, don't rename or remove a setting, or change the example's `packages:`, without a
  ⚠️ in the changelog.
* [docs/MAPPING.md](docs/MAPPING.md) has the rules for how registers become entities (rule 12 is
  the one on writes), and [docs/DETAILS.md](docs/DETAILS.md) how the files are laid out.
