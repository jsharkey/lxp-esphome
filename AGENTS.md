# Working in this repo

For every agent and human here.

* **After editing any YAML, always run `python3 tools/check_writes.py`**, and fix what it finds
  before you commit.  Every write to the inverter has to go through the `write_holding` script in
  `common/core.yaml`, or `write_holding_bits` for a register that holds more than one setting, because
  that is where `settings_read_only` is enforced.  An entity that writes any other way would change settings on an inverter that its owner made read-only.  The
  easy one to miss is a `number` or `select` with no `write_lambda`: it builds and works, but
  ESPHome writes the register itself.
* **Then run `python3 tools/entities.py`** (it needs ESPHome and PyYAML).  It fails if a published
  entity's name, icon or range is no longer what `docs/entities.yaml` records.  Home Assistant knows an
  entity by its name, so a changed one loses its history.  Use `--update` only for a change
  that was asked for.
* **Raise the version with every change to the firmware**: `project: version:` in `common/core.yaml`, by 0.01
  (1.02, 1.03, ... 1.10), in the same commit or pull request.  Once per pull request is enough, however many commits it
  has.  Check `main` again just before merging: if it already has your number, take the next one.  A change
  that isn't in the firmware, such as to the docs, `tools/` or comments, doesn't count.  The version is how
  someone with a problem can tell us what they are running.
* [docs/MAPPING.md](docs/MAPPING.md) has the rules for how registers become entities (rule 12 is
  the one on writes), and [docs/DETAILS.md](docs/DETAILS.md) how the files are laid out.
