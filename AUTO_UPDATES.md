# Automatic Updates (Payload Manager Neo)

> This feature exists only in **Payload Manager Neo**, the fork maintained at
> [coenflict/ps5-payload-manager-neo](https://github.com/coenflict/ps5-payload-manager-neo).
> The original [PS5 Payload Manager](https://github.com/itsPLK/ps5-payload-manager)
> by PLK does not update payloads automatically.

Neo keeps the payloads it launches current by itself. At every
start it checks each payload in your autoload list against the release its
maintainer published, installs a verified newer version into the same slot,
and only then launches that entry. When there is no network, a source is down,
a download fails verification or the check takes too long, the version that is
already installed is launched instead. Nothing on your PC is involved.

```
WebKit Autoloader ─► jailbreak ─► Payload Manager Neo
                                   │ 1. newer Neo build ready? → hand off
                                   │ 2. HTTP server + browser start
                                   │ 3. update worker ──────────────┐
                                   │ 4. autoload countdown           │ catalog refresh
                                   │ 5. for each autoload entry:     │ per payload, in sequence order:
                                   │      wait for its check ◄───────┤   maintainer release (GitHub/Gitea)
                                   │      (bounded by the budget)    │   curated catalog
                                   │      launch                     │   verify → install → keep previous
                                   │ 6. boot guard probation (90 s)  └ other payloads, manager channel
```

## What happens at startup

1. **Crash check.** If the previous boot stopped while an *updated* payload was
   being launched (or within 90 seconds after the sequence finished), that
   payload is restored to its previous version and the failing version is
   skipped from then on. This also covers an update installed by hand in an
   earlier session that is launched for the first time. Payloads that were not
   updated are never touched.
2. **Manager handoff.** If a newer build from this manager's own release
   channel was downloaded earlier, the manager hands off to it (see
   [Self-updates](#payload-manager-self-updates)).
3. **Update pass.** A background worker refreshes the catalogs and then checks
   payloads in autoload order, so the first payload of your sequence is ready
   first. Payloads that are installed but not in the autoload list are checked
   afterwards, at most twice a day.
4. **Autoload.** The countdown runs in parallel. Before each entry launches,
   autoload waits for that entry's own check to finish, at most until the
   *budget* (default 20 s, counted from startup) is used up. If an update
   arrives after the budget, it is installed for the next boot.

Typical overhead with a working connection is a second or two, mostly hidden
behind the countdown. Repeated boots within 10 minutes reuse the previous
answer without any request.

## Where versions come from

A payload without its own repository setting is compared against two sources,
and the highest acceptable version wins. A payload that
[follows its own repository](#following-one-repository-pinning) uses only that
repository.

| Source | How it is found | Integrity |
| --- | --- | --- |
| **Maintainer release** (upstream) | The catalog's `source`/`source_direct` links (or your override) name the GitHub or Gitea/Forgejo repository. The release asset is matched by a pattern derived from the asset the catalog uses, e.g. `ps5upload-*.elf` or `kstuff.elf`. | GitHub's published SHA-256 `digest` for the asset |
| **Catalog** (the mirror or your custom sources) | The cached repository entry with the same id | The catalog `checksum` |

This makes updates *upstream-first*: a new release is picked up directly from
its maintainer even before the curated mirror updates, while the mirror still
covers payloads whose upstream publishes no checksum. When the upstream download fails or fails verification, the catalog
copy is tried next if it is also newer.

A release that ships only a `.zip` works too, as long as the archive holds a
single payload or the catalog names the file (`extract_file`). The archive is
verified first, then the payload inside it.

Every download is then checked again before it is installed:

- SHA-256 must match the published digest/checksum;
- `.elf` files must be x86-64 ELF64 executables, and `.bin` files must not be an
  HTML/JSON error page;
- the replaced payload and its metadata are kept in the slot (`.previous`) and
  the slot is replaced atomically, so a failure leaves the installed version
  untouched.

Releases on GitHub are requested with `If-None-Match`; unchanged answers (HTTP
304) do not count against GitHub's anonymous limit of 60 requests per hour. If
the limit is reached anyway, upstream checks pause until GitHub's reset time
and the catalog keeps working. If GitHub is unreachable, it is skipped for a
minute instead of costing one timeout per payload.

## Choosing what gets installed

Open **Updates**. Each installed payload has a policy:

| Policy | Behaviour |
| --- | --- |
| **Safe** (default for most payloads) | Installs new versions automatically, but a change of the major version (`1.x` → `2.0`) waits for your approval. |
| **Automatic** | Installs every newer verified version. |
| **Notify only** (default for kernel payloads) | Shows available versions; you install them with one click. |
| **Off** | Never checked. |

Kernel payloads such as kstuff, etaHEN and Linux loaders default to *Notify
only*, because a build that doesn't match your firmware can panic the console.
A policy you choose yourself is always kept. One exception, once: Neo 0.7 saved
*Safe* for a payload whenever you changed any of its settings, so an old *Safe*
counts as "not chosen" and kernel payloads go back to *Notify only*.

### Firmware support

Neo reads the console's firmware and compares it with what a release says it
supports. The release's own notes count most, then the catalog's `fw_min` and
`fw_max` fields, then the catalog description (for example "FW 1.00-13.60").

- **Not for your firmware:** never installed automatically, whatever the
  policy. You can still install it by hand after a warning.
- **Unknown:** ordinary payloads follow their policy. Kernel payloads wait for
  your approval, unless you chose *Automatic* yourself for a payload that
  follows its own repository.
- **Supported:** the policy decides. Support for your firmware never skips the
  checksum or an approval.

Maintainers write this in many ways, so a missing or unclear statement counts
as unknown, not as supported.

### Following one repository (pinning)

On firmware 14.xx the working build of a payload often comes from somebody
else than the catalog's. Under **Updates → the payload → Follow a repository**
you enter `owner/repo` or a GitHub address. From then on:

- only that repository counts. The catalog is not compared and not used as a
  fallback, so a higher version number there can't replace your build;
- if the installed build came from somewhere else, the repository's newest
  release is offered as a *switch*. It is never installed by itself, and it is
  offered even if its version number is lower. If your file is identical to one
  of that repository's releases, Neo recognises it and only records the version;
- the newest release is the one published last, not the one with the highest
  number. Tags with typing errors don't win that way.

**Example: kstuff on 14.23.** The catalog's kstuff-ng 1.05 is for firmware up to
13.60. The 14.23 build is published at `Fenix46/kstuff-ng-14.23` with lower
version numbers. Add it with **Get payloads → Add your own → From GitHub** (or upload
the ELF and let it follow that repository), and Neo keeps you on that line.

### Further protections

- **Stable only.** Releases flagged as prerelease, and tags containing words
  such as `alpha`, `beta`, `rc`, `pre`, `dev`, `test` or `nightly`, are ignored
  unless you include prereleases for that payload, or already run a prerelease
  of it. Version suffixes like `2.5B` are not treated as prereleases.
- **Restore.** *Restore vX* swaps the previous version back in. The version you
  restored away from is skipped until you click *Allow again* or a newer
  version appears.
- **Only the right file.** If a release has no file with your payload's name,
  Neo may suggest the closest one, but installs it only after you approve it.
- **Every way of installing is covered.** Updates from the Updates page, from
  Get payloads, through the [Payload API](PAYLOAD_API.md), and files you upload
  or import from USB all keep the replaced version and are watched by the crash
  check at the next start. The Payload API can't install something these rules
  hold back, and can't update a payload that follows its own repository.

## Payload Manager self-updates

Every build embeds the GitHub repository whose releases may update it
(`PLDMGR_CHANNEL:<owner/repo>`). A build only hands off to, or downloads, a
manager carrying the **same** channel marker:

- Neo follows `coenflict/ps5-payload-manager-neo` releases and ignores builds of
  the original Payload Manager — including its update files already on the
  console and the `pldmgr` entry in the original payload catalog;
- original Payload Manager builds carry no marker, so they never pick up a Neo
  build either.

New manager releases are downloaded in the background (SHA-256 digest, embedded
version and channel must all match) into `/data/pldmgr/self/` and start the next
time the manager is launched. If a new build fails to come up after the
handoff, the next start notices, stays on the working build and skips that
version.

## One-time setup with WebKit Autoloader

WebKit Autoloader runs the *unified autoloader*, which starts the original
Payload Manager built into it — unless it finds a `ps5_autoloader` folder with
an `autoload.txt`. Neo is started by putting it in that folder once.

### 1. Get the Neo file

Download `pldmgr_vX.Y.Z.elf` from the
[Releases](https://github.com/coenflict/ps5-payload-manager-neo/releases) page
and rename it to **`pldmgr.elf`**. Also create a plain text file named
**`autoload.txt`** containing this single line:

```text
pldmgr.elf
```

Both names are case-sensitive. (Maintainers: a release is published with
*Actions → Release On-Demand → Run workflow*; bump `MENU_VERSION` in
`include/pldmgr.h` before each new one.)

### 2. Put both files in `/data/ps5_autoloader/` — choose one way

**A. With ps5upload from your computer (no USB needed).**

1. On your computer, make a folder named `ps5_autoloader` containing
   `pldmgr.elf` and `autoload.txt` (the single line `pldmgr.elf`).
2. Launch WebKit Autoloader as usual; the original Payload Manager starts. In
   **Get payloads**, install and launch **ps5upload**. WebKit Autoloader's ELF
   loader only accepts payloads sent from the console itself, so start the
   helper this way rather than with the app's *Send payload* button.
3. In the [ps5upload](https://github.com/phantomptr/ps5upload) app, enter the
   6-digit code the console shows (only the first time) to pair.
4. In ps5upload's file browser, upload the `ps5_autoloader` folder into
   `/data`, so that `/data/ps5_autoloader/pldmgr.elf` and
   `/data/ps5_autoloader/autoload.txt` exist.

Payload Manager's own upload button does not work for this: it stores files in
its payload library, not in `/data/ps5_autoloader/`.

**B. With a USB drive.** Put the folder on the drive:

```text
USB root/
└── ps5_autoloader/
    ├── autoload.txt
    └── pldmgr.elf
```

and add `@sync` as the *first* line of `autoload.txt`:

```text
@sync
pldmgr.elf
```

Launch WebKit Autoloader once with the drive inserted. After Neo has started,
`@sync` moves the folder to `/data/ps5_autoloader/` and removes it from the
drive. (If your autoloader version ignores `@sync`, use way A or keep the drive
inserted.)

### 3. Restart and configure once

Launch WebKit Autoloader again: Neo now starts instead of the original. Open
`http://<PS5-IP>:8084` and:

- install your payloads from **Get payloads**, so each one knows its source;
  payloads you uploaded yourself can follow a repository, see
  [Following one repository](#following-one-repository-pinning);
- put them in order under **Autoload** (delays such as `!4000` still work)
  and enable it;
- review the policies under **Updates**.

Your existing payloads, autoload list and settings carry over: Neo uses the same
storage as the original.

From then on the flow is: launch WebKit Autoloader → jailbreak → Neo → (newer
Neo build? hand off) → payload updates → your sequence.

The copy in `/data/ps5_autoloader/` never needs to change; newer Neo builds are
picked up from `/data/pldmgr/self/`. Replacing it occasionally saves the short
handoff (about a second) at each start.

To go back to the original Payload Manager, delete `/data/ps5_autoloader/` (or
its `autoload.txt`).

## Setup with the ElNino autoloader

The [ElNino autoloader](https://github.com/amrly02/elnino-autoloader) (v0.6)
starts a copy of Payload Manager NG that is stored inside it, also when the
console is offline. NG, like the original Payload Manager, first looks in its own
storage for a newer manager and hands over to it. Neo uses that:

1. Upload `pldmgr_v0.8.0.elf` (keep the name) to
   `/data/pldmgr/payloads/pldmgr/`, for example over FTP. Create the folder if it
   doesn't exist.
2. Start the autoloader as usual. NG starts, finds Neo and hands over before it
   runs any autoload.

Things to know:

- NG only hands over to a **higher version number than its own**. NG 0.7.8 hands
  over to Neo 0.8.0, but not to Neo 0.7.1. If a later autoloader ships a manager
  with a higher number than your Neo, put a newer Neo build in that folder.
- When NG installs an update of itself, it removes other manager files from that
  folder. Neo runs before that can happen, but put Neo back if NG starts again.
- Neo's own updates arrive in `/data/pldmgr/self/` and don't touch this folder.
- NG's *autoload groups* are not used by Neo. Payloads that you start through a
  group have to be in the normal **Autoload** list.
- `ps5_autoloader/autoload.txt` belongs to the WebKit, Y2JB, BD-JB and Lua
  autoloaders above. ElNino's readme mentions it, but v0.6 contains no code that
  reads it.

This is based on the source code of both projects; it has not been tried on a
console yet.

## Offline starts and NanoDNS

Without a network the installed payloads start as they are. If you block Sony's
servers with **NanoDNS** and it is part of your autoload list, names can't be
resolved until it runs. Neo notices that in about a second and a half, starts the
installed payloads right away, and repeats the check a few seconds after the
sequence has finished. Updates it finds then are ready for the next start.

Put NanoDNS first in the list, so that everything after it has working name
resolution.

## Limitations

- **Hardware validation.** The update logic is tested on a host against a local
  GitHub/catalog fixture (see `tests/run_updater_tests.py`), and all sources
  compile and link against the PS5 SDK libc without warnings, but it has not run
  on a console yet. Watch the first boots once in **Settings → Open Log Viewer**
  (`[Updater]`, `[Autoload]`, `[BootGuard]`, `[Channel]` lines).
- **Archives.** Only `.zip` files that contain one payload are unpacked. Apps
  that consist of several files, and `.7z` or `.rar` archives, are not.
- **Firmware statements are other people's text.** Neo can only act on what a
  release or catalog says. It can't test whether a build works on your console.
- **Checksums.** Assets uploaded to GitHub before mid-2025 and most non-GitHub
  forges publish no SHA-256 digest; such releases are only installed when you
  allow it for that payload, otherwise the catalog's verified copy is used.
- **Ambiguous assets.** If a release contains several files matching the
  pattern and none of them is exactly the release tag substituted into it, the
  release is skipped rather than guessed. Set a file name pattern for that
  payload to choose.
- **Crash detection is a heuristic.** Turning the console off within 90 seconds
  after an autoload that installed updates looks like a crash and restores the
  previous versions of those payloads (and skips the new versions until you
  allow them again).
- **Manager updates** take effect at the next start, not mid-boot.
- **No authentication.** As before, anyone on your LAN who can reach port 8084
  can manage payloads, including their update sources. Keep the console on a
  trusted network.
- Translations of the new screens exist for English and Dutch; other languages
  show English until translated.

## Files

| Path | Content |
| --- | --- |
| `/data/pldmgr/updates.json` | Update settings and per-payload policies/overrides |
| `/data/pldmgr/upstream/` | Cached release lists, ETags, rate-limit pause |
| `/data/pldmgr/boot_guard.txt` | Launch state used by the crash check |
| `/data/pldmgr/self/` | Downloaded manager builds and handoff health state |
| `/data/pldmgr/payloads/{repo,local}/<slot>/.previous/` | Previous version of an updated payload |

## API

| Route | Method | Purpose |
| --- | --- | --- |
| `/updates_status` | GET | Settings, manager channel and per-payload state |
| `/updates_check` | POST | Start a manual check (fresh conditional requests) |
| `/updates_apply?slot=[&force=1]` | POST | Install the available version now; `force=1` is needed for a release that doesn't support the console's firmware |
| `/updates_rollback?slot=` | POST | Restore the previous version and skip the replaced one |
| `/github_inspect?repo=[&prerelease=1]` | GET | Newest release of a GitHub repository, its files and firmware support |
| `/github_install` | POST | Install a file of that release as a tracked payload: `{repo, asset, prerelease, force}` |
| `/updates_settings` | POST | Partial JSON update: `enabled`, `budget` (0–300 s), `self_update`, `payloads: {"<slot>": {policy, prerelease, unverified, repo, asset, skip} \| null}` |

The POST routes follow the same origin/marker policy as all other actions.
`/autoload_status` additionally reports `"updating": true` while the sequence
waits for an entry's update.
