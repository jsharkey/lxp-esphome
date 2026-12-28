# Proposal: install a version instead of editing a clone

Status: **proposed**, 2026-12-28.  Nothing here is decided or built yet, except where it says so.  Please comment on
[the open questions](#open-questions) in particular.

## Summary

Today people clone this repo and set up a file inside it.  We propose that they keep one small YAML of their own, which
names a released version and loads the rest from GitHub.  Updating then means changing one line, and so does going back.

We would add one entry point (`package.yaml`), checks on every pull request, and a tag for every version.  Entity names, Home
Assistant history and existing `dongle.yaml` files keep working.

## The problem

* `dongle.yaml` was tracked by git, so `git pull` stopped for anyone who had edited it whenever we changed it too.
* The first step, already made with this proposal, is to ship it as `dongle.yaml.example` and have git ignore the user's copy.
  That fixes `git pull`, but the copy goes stale: its comments, and the `packages:` block that says how our files fit together.
* There are no releases.  Everyone gets whatever `main` was when they last pulled.
* Nothing runs our checks but the person making the change.

## What other projects do

We read the files of 16 ESPHome projects in December 2026, picked for being popular or like ours.  It isn't a ranking.

* **A small user file that loads the project from GitHub is the usual way**:
  [NSPanel Blueprint](https://github.com/Blackymas/NSPanel_HA_Blueprint),
  [ratgdo](https://github.com/ratgdo/esphome-ratgdo), [econet](https://github.com/esphome-econet/esphome-econet),
  [YamBMS](https://github.com/Sleeper85/esphome-yambms), [Tion](https://github.com/dentra/esphome-tion) and
  [a Deye inverter project](https://github.com/Lewa-Reka/esphome-deye-inverter), the one most like ours.
* **13 of the 16 run checks on pull requests**, and several also build on a schedule, to notice when ESPHome changes.
* **Most follow `main`; only Tion pins a release in its examples.**  We would pin anyway.  YamBMS's notes for 1.8.1 warn
  people on remote packages that their "next compile will fail" until they change their YAML.  This firmware writes settings to an
  inverter, so an update should be a choice.

## The design

```
package.yaml           new: the one file users load
common/, <model>/      ours to rearrange
hardware/              our boards, and new: none.yaml, to bring your own
dongle.yaml.example    for those who work from a clone
docs/SETTINGS.md       new: every setting, its default and its models
.github/workflows/     new: checks and releases
```

What a user has, next to their `secrets.yaml`:

```yaml
substitutions:
  model: 18kpv
  hardware: m5stack-atom-tail485
  timezone: "America/Denver"
  # and only the settings they want to change

packages:
  lxp:
    url: https://github.com/jsharkey/lxp-esphome
    ref: v1.19            # the version to run
    files: [package.yaml]
```

From a clone it's the same, with `lxp: !include package.yaml` as the package.

**What we keep stable**: `package.yaml`, the names of settings and entities, and the keys in `secrets.yaml`.  Breaking one
needs a ⚠️ in the changelog.  Everything else can move, once old copies of `dongle.yaml` no longer matter (see [Risks](#risks)).

## The steps

Each is a pull request of its own, and is useful without the next.

1. **Entry point.**  Add `package.yaml` and `hardware/none.yaml`.  Set `webui_common_dir` to `./`, so that our headers and
   web files are found next to our own YAML.  Have `tools/entities.py` check a git package too.
   *Done when* all five models come out the same both ways, and a real dongle has been flashed.
2. **Catch mistyped settings.**  Today `settings_readonly: true`, with an underscore missing, builds without a warning and
   **leaves writes on**.  Files written by hand make that likelier.  Stop the build on a name that is close to one of ours, and
   show whether it's read-only in the web interface and the log.
   *Done when* that typo stops the build.  How is still open.  Finish this before recommending the new way to anyone.
3. **CI.**  On pull requests: `check_writes.py`, `entities.py`, `test_offgrid_simulation.py` and a full build of every model.
   Every week: the same with the newest ESPHome.
4. **Releases.**  When the version in `common/core.yaml` changes on `main`, CI tags it and publishes its section of the changelog.
   It's marked as a pre-release until someone has run it on a real inverter.
5. **Docs.**  Write `docs/SETTINGS.md`, and have CI check that it lists the same settings as `dongle.yaml.example`.  Rewrite the README
   around the new way, and move working from a clone to [DETAILS.md](DETAILS.md).

## For people who already use it

| They have | What they do |
|---|---|
| An edited `dongle.yaml` | [Move it aside](../README.md#updating) for one `git pull`.  Its `packages:` block still works |
| More files, such as `dongle-garage.yaml` | Nothing |
| A board file of their own in `hardware/` | Nothing with a clone.  Otherwise, set `hardware: none` and move it into their YAML |
| No more need for a clone | Copy their settings to the new file.  With the same `name` and `api_key`, Home Assistant should see the same device |

## Release tags, and rewriting history

**A published tag never moves and is never deleted.**  A bad release gets a new version, and a warning in its notes.

We tried what ESPHome 2026.12.2 does for someone who pins a tag:

| What we do | What they get |
|---|---|
| Rewrite `main`, leave the tag | The same firmware as before.  The tag keeps the old commits |
| Move the tag | **Different firmware under the same version number**, without a warning, at the first build after `refresh` (a day by default) |
| Delete the tag | **The build fails**, once `refresh` has passed or on a new computer.  A dongle that's already flashed keeps running |

So `main` could be rewritten without breaking pinned users, but anyone with a clone would have to reset it, and open pull requests would
need a rebase.  We shouldn't do it to tidy up.

The case that may force it is something that must not be public, such as a password or a file we may not share:

1. If it's a password or a key, replace it first.  Treat it as known to others, whatever we do next.
2. Rewriting `main` isn't enough, as every tag made since still has the file.  Delete those tags and their releases.
3. Don't use their numbers again.  Release the cleaned-up code as a new version, so nobody has two firmwares called 1.19.
4. Tell people to change their `ref`, as their next build will fail.
5. Ask GitHub Support to clear cached copies.  Forks and clones keep theirs, which we can't undo.

It's far better to stop it from getting in: CI should look for secrets and for file types that don't belong here, before the first tag.
Protect `main` and the `v*` tags in GitHub's settings, so that neither is rewritten by accident.

## What we tried

With a prototype, `esphome config` passes for:

* all five models as a git package, giving the same config and C++ as a checkout, apart from order, paths and timestamps
* a `dongle.yaml` with the old `packages:` block, and a second inverter's file that includes it
* a board of one's own, with `hardware: none`

**Not tried**: a full build, loading it from GitHub rather than from a git repo on the same computer, ESPHome inside Home Assistant, or
a real dongle.

## Risks

* **People who pin a version miss fixes.**  The README should suggest watching the repo's releases, and the notes should say plainly when an
  update matters.
* **Old copies of `dongle.yaml` include `common/core.yaml`, `hardware/` and the models' files directly.**  Those have to stay where
  they are until we decide to drop that.
* **A new ESPHome can break an old release.**  The weekly build warns us, and each release should say which ESPHome it was tried with.

## Not part of this

* **Making the core an ESPHome component.**  It would check settings properly and put every write in one place, but it's a rewrite.
* **Installing from a browser.**  The model, the battery packs and read-only are all fixed at build time, and every device needs its own keys.

## Open questions

1. Should loading from GitHub be the main way in the README, with a clone second?  *Proposed: yes.*
2. Should CI tag every version by itself?  *Proposed: yes, as nearly every pull request raises it.*
3. Who tries a release on a real inverter before it stops being a pre-release, and for which models?  If nobody can, the
   notes should say so.
