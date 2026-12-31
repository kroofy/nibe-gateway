# Changelog

User-facing changes per release. `scripts/publish-github-release.sh` publishes the section for the version being
released as the GitHub release notes, so every release needs a section here before it is published. Each release
also carries the fresh-card image (`nibe-gateway-alpine-<version>.img.xz`) for new installations and the signed
app update (`nibe-gateway-<version>.tar`) for the gateway's Updates page. Starting with 0.1.38,
releases also include a signed OS bundle (`nibe-os-alpine-<version>.tar`) for existing Alpine gateways.

## 0.1.40 — Unreleased

- **One confirmation for app and OS updates.** Once both components run 0.1.40 or later,
  choose **Install app and OS** on the Updates page. The gateway verifies both downloads,
  checks the new app, then reboots the Pi to try the new OS. Pump communication pauses
  and alarm 251 may appear.
- **Retry just the part that needs updating.** If the app fails its checks, the OS stays
  untouched. If the OS trial fails, the new app stays installed on the previous OS.
  Sign in again and check for updates to retry. Settings and history stay on the card.

## 0.1.39 — 2026-12-31

- **Check for app and OS updates together.** The Updates page shows the installed gateway app,
  operating system and Linux kernel. It can offer an OS upgrade even when the app is up to date.
- **Choose when to reboot.** Download and verify the signed OS bundle while the gateway keeps
  running. Installation requires confirmation. The reboot briefly interrupts pump communication
  and may trigger alarm 251.
- **Follow the trial after restart.** Sign in again to see whether the new OS passed its checks.
  If the trial fails, the Pi returns to the previous OS. Settings and history stay on the SD card.

## 0.1.38 — 2026-12-31

- **Pi Zero W stability.** The appliance OS now uses Raspberry Pi kernel 6.12.119. If the Pi misses a
  timer deadline while setting it, the kernel schedules another interrupt. This addresses a stall
  during SD card operations that can interrupt communication with the pump and trigger alarm 251.
- The kernel is included in the fresh-card image and the signed OS bundle. Existing Alpine gateways
  need the OS update for this fix. The Updates page installs only the gateway application.
  Heating controls and history settings are unchanged.

## 0.1.37 — 2026-11-14

- **The history writes about 20 times less to the SD card**, about 37 MB a day instead of 740 MB (measured by
  replaying a real installation's samples, not yet on a Pi). Samples are saved every 5 minutes, the 15-minute
  aggregates every 15 minutes and the hourly ones every hour. Opening a chart saves the waiting samples first, at
  most once a minute.
- A reset or power cut can now lose up to the last 5 minutes of history, not 1 minute.
- **The history takes less space.** Samples are stored in time order, which drops an index. A 14-day database of
  46 registers went from 39 MB to 23 MB. The first start after the update rebuilds the stored samples once, in the
  background; expect about a minute on a Pi Zero, during which new samples may be missing from the history.
  Releases before this one can still read and write the rebuilt history after a rollback.
- **Fix: freed space was not given back.** After old samples were deleted the history file stayed at its largest
  size, so the 160 MiB limit would have been hit early and would then have deleted all raw samples.
- **At the 160 MiB limit the oldest hourly history goes first**, a month at a time, and the last two weeks keep
  their full detail. Before, the recent samples were given up. With 46 registers the limit is reached after about
  four and a half years.

## 0.1.36 — 2026-11-01

- **Fix: an update could fail right after staging.** The updater could refuse a request sent the moment staging
  finished, so an install could stop with "update rejected". Nothing was harmed, and the staged release stayed ready
  for another try. The fix is in the updater, which is part of the OS, not the app update, so a Pi gets it with its
  next OS update or a fresh card.
- The end-to-end update test works again and now runs in CI on every push.

## 0.1.35 — 2026-11-01

- **Lease for holiday mode.** Writes to 48043 (holiday mode, 0 = off, 10 = on) can carry `lease_seconds`, like the
  heating offset and the setpoints, so a controller that holds holiday mode on cannot leave the house without hot
  water if it dies. Unlike those registers, a lapse does not restore the earlier value: it always turns holiday mode
  off, even if it was switched on at the pump. A write without a lease still ends the lease.
- Keep any watchdog you have for now: a lease does not help if the gateway itself is down, and a release older than
  this one will not restore a lease on 48043 after a rollback.
- The error for a register that cannot be leased now lists all leasable registers as one list.
- Not yet checked on the pump (HP-48).

## 0.1.34 — 2026-11-01

- The Updates and Wi-Fi pages now call the setup network open, not secured, which is what it has been since 0.1.33.
  Network recovery says that an admin password is still required on it.
- API docs: the alarm reset is described as writing 45171 = 0, then 1, and read probes as at least 0.8 s apart. The
  gateway already behaved this way. The probe status text says the same.
- Developer documentation was corrected against the code. Design records and workstream logs were removed, with the
  facts that still matter kept as notes in `AGENTS.md`. No change to how the gateway behaves.

## 0.1.33 — 2026-10-31

- **Faster card flashing.** The fresh-card image now holds only the boot partition and the system, about a tenth
  of the bytes, so writing a card takes a minute or two instead of about 25 minutes. The first boot completes the
  card's layout by itself (both system slots and the data partition) and then boots normally; it takes a little
  longer and leaves a trace in `nibe-trial/` on the boot partition. If that first boot fails, write the card
  again.
- **Open setup network.** An unprovisioned gateway opens the Wi-Fi network `NIBE-Gateway-XXXX` without a
  password, and while no administrator exists, a phone or laptop on that network can create the first admin
  without the device setup token. No label or printout is needed any more. From the home network, Tailscale or
  anywhere else the token is still required until an admin exists. Anyone in radio range can claim an
  unprovisioned gateway first, so create the admin right after the first boot or a factory reset, and check that
  the account is yours. The recovery network is open too, but it needs the admin login. `GET
  /api/v1/setup/status` reports `setup_token_required` for the asking client.
- **The gateway stays reachable if the setup network does not start.** It used to exit, taking the web page down
  with it. Now it reports `offline` with the error and retries the setup network after 30 seconds, then less
  often, up to every 5 minutes.
- Fix: cards written with the `0.1.31-firstboot.2` and `0.1.31-firstboot.3` test images could not update to a
  release (the update failed to start the gateway). This release repairs that the first time it starts, so
  update those cards to 0.1.33 or later; 0.1.32 still fails on them.
- Checked on the Pi: the first-boot layout. Not yet checked on the Pi: the open setup network (HP-47).

## 0.1.32 — 2026-10-31

- **Audit log.** A new **Audit log** page lists every change made to the gateway and the pump, newest first: who
  made it (the admin, an API key by name, MQTT, or the gateway itself when a lease lapses), what was changed, and
  whether it worked, with the error when it did not. For every register write it also shows what the pump
  answered and the value read back, whatever caused the write. Passwords and keys are never stored; reads and
  sign-ins are not listed. The newest 1000 entries are kept across restarts and updates. API:
  `GET /api/v1/audit` (admin session only).
- **Active leases** are listed at the top of the Audit log page: register, holder, leased value, the value restored
  when it lapses, and the time left. Until now only the heating-offset lease was shown, on Controls.
- The log starts with this release. Not yet checked on the pump (HP-46).

## 0.1.31 — 2026-10-31

- **Leases for hot-water and heating setpoints.** Writes to 47045 (hot water start temperature, economy), 47049
  (hot water stop temperature, economy) and 47375 (heating stop temperature) can carry `lease_seconds`, like the
  heating offset. If the writer does not renew in time, the gateway restores the value it read before the first
  leased write, so the pump goes back to normal even if the controlling system (for example Home Assistant) dies.
  A write without a lease ends the lease. HTTP: `lease_seconds` on `POST /api/v1/controls/register-write`. MQTT:
  `{"value": 45, "lease_seconds": 600}` on `<base>/register/<id>/set`. Degree minutes (43005) is deliberately not
  leasable.
- The heating offset (47011) can now also be leased over MQTT. All leases share one implementation.
- `GET /api/v1/status` lists every lease in `register_leases`. `heating_offset_lease` is unchanged.
- Not yet verified on the pump (HP-45).
- **Fresh-card image for new installations** attached to the release from now on. It is checked by inspection and
  by booting it in QEMU, but has not yet been written to a real Pi's card (HP-40); report problems as an issue.

## 0.1.30 — 2026-10-31

- **One-click software updates.** The Updates page has one "Software update" panel with a single Install action.
  It downloads, verifies and activates after one confirmation, shows progress through download, verification and
  restart, and reloads into the new interface. Installing from a file and the updater details are still there,
  under "Install from a file" and "Technical details".

## 0.1.29 — 2026-10-31

- **Read, write and poll any register** from the admin UI, the HTTP API and MQTT.
  - Write any register number with any encodable value, raw or catalog-scaled. Still one write at a time, sent
    once, read back. On by default; `--no-open-writes` or `"open_writes": false` keeps only the named controls.
  - Read any register now and get the pump's answer.
  - Choose per register whether it is polled fast, slow or not at all, from the Register explorer, the API or
    MQTT. Choices survive restarts and updates.
  - MQTT (with "Accept commands" on): `<base>/register/<id>/set`, `/set_raw`, `/get` and `/poll`.
- Home Assistant discovers newly polled registers without a restart.

## 0.1.28 — 2026-10-31

- CI fixes. First release installed through Online updates on the owner's pump (HP-43).

## 0.1.27 — 2026-10-31

- Updates page: neutral wording for online updates.

## 0.1.26 — 2026-10-31

- Initial public release: the gateway, admin UI, HTTP API, MQTT with Home Assistant discovery, history, signed
  A/B application and OS updates, and online updates from GitHub Releases.
