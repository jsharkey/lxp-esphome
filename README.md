# lxp-esphome

Watch and control your solar hybrid inverter entirely over your own network, with no cloud.  A small
ESP32 on the inverter's RS485 Modbus port, running these [ESPHome](https://esphome.io/) configs, gives
you a dashboard and settings editor of its own, and works with Home Assistant if you have it.

It supports:

* EG4 12000XP (LuxPower SNA-US 12K)
* EG4 18kPV-12LV (LuxPower LXP-LB-US 12K)
* EG4 6000XP (LuxPower SNA-US 6000)
* EG4 XR 60 (FlexBOSS Pro): **experimental**
* EG4 GridBOSS (MID): **experimental**

> [!WARNING]
> **XR 60 and GridBOSS support is experimental.**  It comes from studying the factory firmware and EG4's
> own app, and **nobody has tried it on a real unit yet**.  Readings can be wrong, and a wrong setting
> can switch off your loads or damage equipment.  We strongly recommend `settings_read_only: true` in
> `dongle.yaml`, which [blocks every settings change](#read-only).  Keep it on until you have compared
> the readings with EG4's app, and tell us what you find.  More about the
> [XR 60](docs/DETAILS.md#eg4-xr-60) and the [GridBOSS](docs/DETAILS.md#eg4-gridboss).

<p>
  <img src="images/webui-overview.png" alt="Overview: PV, battery, grid and load, with a graph of the last 24 hours" width="64%">
  <img src="images/webui-charge.png" alt="On a phone: the Charge settings, each with its register number and allowed range" width="31%">
</p>

*The built-in web interface on a computer and on a phone, showing simulated values for an 18kPV.*

* **Fully local.**  No cloud, account or internet connection needed: the device talks to the inverter
  itself, and serves everything itself.
* **Works without a Wi-Fi network.**  In [hotspot mode](#without-a-wi-fi-network) the device always has its
  own password-protected Wi-Fi: join it with your phone, and the web interface opens.  That suits an off-grid
  cabin or a shed out of range.  If you do have Wi-Fi, the same hotspot comes up whenever the device can't
  join it, so you can still get in, or enter a new Wi-Fi password without reflashing.
* **A dashboard and settings editor on the device.**  See PV, battery, grid and load at a glance, with a
  graph of the last 24 hours.  Every published reading and setting is there too, sorted by topic, and it
  asks before it changes anything.  It works on a phone, and without Home Assistant.  You can
  [leave it out](#web-interface) if you don't want it.
* **Full Home Assistant support.**  Home Assistant finds the device on your network, and with its API key
  adds every published reading and setting as a ready-named entity, plus a device for each battery pack.
* **Keeps the inverter's clock right.**  It sets the clock every day, and again about 5 minutes after a
  daylight saving change, using the `timezone` in your config.  No more changing it by hand twice a
  year.  It gets the time over your network, from the internet or a time server of your own.
* **Carefully vetted registers and limits.**  We traced each register through the inverter's own factory
  firmware and compared it with the manuals, and publish only what we rate high or very high confidence
  on that model.  The range of each number you can set is the stricter of what the manual says and what
  the firmware accepts, where both give one.  [How we vetted the settings](#how-we-vetted-the-settings)
  has more.
* **Read-only if you want.**  [One option](#read-only) blocks every change to the inverter's settings,
  apart from keeping its clock set.

## Getting started

### 1. Get the hardware

The most user-friendly way to get started is using M5Stack ATOM and TAIL485 modules:

* [M5Stack ATOM](https://docs.m5stack.com/en/core/ATOM%20Lite)
  (DigiKey [2221-C008-ND](https://www.digikey.com/en/products/result?keywords=2221-C008-ND))
* [M5Stack TAIL485](https://docs.m5stack.com/en/atom/tail485)
  (DigiKey [2221-T002-ND](https://www.digikey.com/en/products/result?keywords=2221-T002-ND))

The [LilyGo T-CAN485](https://github.com/Xinyuan-LilyGO/T-CAN485) works too.  It's a single board with
RS485 built in: set `hardware: lilygo-t-can485` in `dongle.yaml`, and use its own 12V/GND and RS485 A/B
terminals wherever the steps below mention the ATOM or TAIL485.  Its power input is rated for 5V to 12V.

For any other board, see [Other hardware](#other-hardware).

### 2. Configure and flash

1. Copy `secrets.yaml.example` to `secrets.yaml` (git ignores it), and fill in your Wi-Fi, the
   API/OTA key (`openssl rand -base64 32`), and a `web_password` of your own for the web interface.
1. Copy `dongle.yaml.example` to `dongle.yaml` (git ignores it too), and set it up: your inverter's `model` (`12000xp`, `18kpv`, `6000xp`, `xr60` or `gridboss`), its
   timezone, how many battery packs to show, and a name if you want your own.
   **For an XR 60 or GridBOSS, also set `settings_read_only: true`**: they are experimental.  A GridBOSS
   needs its `smart_port_1` to `smart_port_4` too.
1. With [ESPHome](https://esphome.io/guides/installing_esphome) 2026.12 or later installed, and the ATOM
   plugged into your computer by USB, build and flash it:

   ```
   esphome run dongle.yaml
   ```

Later changes can be flashed over Wi-Fi with the same command.  To get a newer version, see [Updating](#updating).

### 3. Connect it to the inverter

1. Connect 12V/GND from the TAIL485 to 12V/GND quick-connectors on the inverter.
1. Connect A/B from the TAIL485 to the inverter's RS485 A/B:
    * **18kPV:** use the clearly marked RS485 terminals.
    * **12000XP:** use either of these, not both.  They appear to share one RS485 bus with EG4's dongle, so
      unplug the dongle whichever you use.  Confirm the pinout on your own unit before you connect
      anything, as it could differ.
        * **The 4-pin connector** that routes out to the external HDMI dongle port: unplug it.  Its black
          and white wires go to A/B on the TAIL485.
        * **The upper-left RJ45 jack** of the five behind the inverter's cover: pin 8 goes to A and pin 7
          to B.  Tested on a 12000XP, and [SolarAssistant documents](https://solar-assistant.io/help/inverters/eg4/IV-12000-XP-IN/rs485)
          the same pins.  It's the left one of the top two, directly above the left Parallel jack.  It had no
          label on the unit we tested, but may be marked CT, CT1 or MPP485 on others.  You can cut one end
          off an Ethernet cable: with T568B wiring, pin 8 is solid brown and pin 7 is white/brown.  Insulate
          the other six wires, and don't use the BAT COM or Parallel jacks in the bottom row.
    * **6000XP:** use marked RS485 terminals if yours has them.  Otherwise, confirm the pinout
      first, and don't rely on the 12000XP's wire colors.
    * **XR 60:** we haven't confirmed which port or pins to use, or tried it.  Check your unit's manual
      first, and see [what isn't proven yet](docs/DETAILS.md#eg4-xr-60).
    * **GridBOSS:** it needs an ESP32 of its own, besides the inverter's.  We haven't confirmed which port or
      pins to use, or tried it.  The only one we found is the Wi-Fi dongle's, so you would probably have to
      unplug EG4's dongle.  See [the details](docs/DETAILS.md#eg4-gridboss).

Here it is in a 12000XP (left, using its 12V/GND quick-connectors) and an 18kPV (right):

<p>
  <img src="images/example-12000xp.jpg" alt="ATOM and TAIL485 wired into an EG4 12000XP" width="45%">
  <img src="images/example-18kpv.jpg" alt="ATOM and TAIL485 wired into an EG4 18kPV" width="45%">
</p>

On a 12000XP, the black cable here is in the RJ45 jack that works for RS485.  The white cable is the battery's, in
BAT COM:

<p>
  <img src="images/example-12000xp-rj45.jpg" alt="The five RJ45 jacks in an EG4 12000XP, with a black cable in the upper-left one" width="45%">
</p>

### 4. Open it

* **In a browser:** open the device's address, for example `http://18kpv.local`.  It asks for your
  `web_password` before the first change.
* **In Home Assistant:** the device shows up as discovered under Settings > Devices & services.  Add it
  with the `api_key` from your `secrets.yaml`.

## Options

`dongle.yaml` explains each of its settings.  To apply a change, flash again.

### Web interface

The page is in the style of the EG4 Monitor Center.  Its Overview tab has PV, battery, grid and load,
now, today and lifetime, and a graph of the last 24 hours.  Its Advanced tab has every entity and
setting by topic (PV, Battery, Grid, Charge, ...), each with the IR or HR number it comes from.

On a GridBOSS, the Overview tab has the grid, backup and non-backup loads, generator and smart ports instead.

Anyone on your network can look at the page, including its log.  Every change needs the `web_password` from your
`secrets.yaml`.  The page asks for it with your first change, and remembers it until you close or reload the
page.  To leave the page out of the firmware, set `web_interface: false`.  `color_scheme` picks its colors: `eg4`, like the EG4 Monitor
Center, or `lux`, like LuxpowerTek's page.  The graph's history is kept in RAM, so it starts over when
the device restarts.  More in [DETAILS.md](docs/DETAILS.md#web-interface).

### Read-only

To never change a setting on the inverter, set `settings_read_only: true`.  We strongly recommend it on
the XR 60 and GridBOSS, which are experimental.  The web interface then shows
settings as plain values, an edit in Home Assistant snaps back to the real value, and only the
inverter's clock is still written.  Set `sync_inverter_clock: false` as well to write nothing at all.
[DETAILS.md](docs/DETAILS.md#read-only-settings) has more.

### Without a Wi-Fi network

**If there's never any Wi-Fi**, set `wifi_mode: hotspot` in `dongle.yaml`, and `wifi_password` in
`secrets.yaml` to what the hotspot should use (at least 8 characters).  The device then always has its own
hotspot, named after itself, such as `18kpv`:

* Join it with your phone, and the web interface opens by itself, or from a "Sign in to network"
  notification.  If it doesn't, open `http://192.168.4.1`.  Your phone may warn that this network has no
  internet, so choose to stay connected.
* That sign-in window closes when you leave it.  Open the same address in your browser to keep it open.
* Without internet the device doesn't know the time.  Press **Set clock** on the Overview tab to set its clock
  and the inverter's from your phone.  The device then keeps the inverter's clock set as usual, until it
  restarts.
* Home Assistant can't connect in this mode.
* To flash a change, run `esphome compile dongle.yaml` while your computer still has internet.  Then join the
  hotspot and run `esphome upload dongle.yaml --device 192.168.4.1`.  This also works for switching to
  `wifi_mode: network`: fill in `wifi_ssid` and `wifi_password` first, and keep the same `api_key`.

**If your Wi-Fi is only down sometimes**, keep the default, `wifi_mode: network`.  When the device can't join
your Wi-Fi for 90 seconds, it brings up the same hotspot until it can.  Join it with the `wifi_password` from your
`secrets.yaml`:

* **To enter new Wi-Fi details**, for example after the password changes, use the page that pops up by
  itself.  There's no need to take the device off the inverter to reflash.
* **For the web interface**, open `http://192.168.4.1`.

While nobody is on that hotspot, the device restarts every 15 minutes, which clears the graph.

### More than one inverter

If you have more than one inverter, set up `dongle.yaml` for the first.  Add a file for each of
the others, such as `dongle-garage.yaml` (git ignores these), with only what differs, and build that:

```yaml
substitutions:
  model: 6000xp
  name: garage-inverter
  friendly_name: Garage inverter

packages:
  dongle: !include dongle.yaml
```

### Other hardware

Set `hardware` in `dongle.yaml` to the name of a file in `hardware/`:

* `m5stack-atom-tail485`: M5Stack ATOM Lite with a TAIL485 (the default)
* `lilygo-t-can485`: LilyGo T-CAN485, tested on a 12000XP

For another board, add your own file there, providing the same `uart_modbus_inverter_1` id.

### Other settings

`dongle.yaml` also sets how often live values are read (`telemetry_interval`) and which time server
to use (`ntp_server`).  Any other [ESPHome setting](https://esphome.io/components/) can go at the
end of it, such as a fixed IP address:

```yaml
wifi:
  manual_ip:
    static_ip: 192.168.1.50
    gateway: 192.168.1.1
    subnet: 255.255.255.0
    dns1: 192.168.1.1  # without this, the dongle can't look up the time servers
```

A hidden Wi-Fi network needs no extra settings.

## Updating

Run `git pull`, read [what changed](docs/CHANGELOG.md), and flash again.  Your `dongle.yaml` and `secrets.yaml` stay as
they are, and a setting that your `dongle.yaml` doesn't have yet gets its default.  To see what is new, compare it with
the example: `diff dongle.yaml dongle.yaml.example`.

**If git still tracks your `dongle.yaml`**, from before it became `dongle.yaml.example`, `git pull` refuses to replace
your edits.  Move them aside for this one update:

```
cp dongle.yaml dongle-mine.yaml
git checkout dongle.yaml
git pull
mv dongle-mine.yaml dongle.yaml
```

## How we vetted the settings

These configs were generated by an AI agent from the
[lxp-firmware](https://github.com/jsharkey/lxp-firmware) register analysis, an extremely
thorough, evidence-first study of each inverter:

* **All the documentation, read side by side.**  Every register was checked against the
  Modbus protocol PDF, the model's own user manual (several revisions), the 18kPV LCD menu
  map and the Monitor Center guides, and each source's label and meaning are recorded.
* **The factory firmware itself, at the instruction level.**  Each model's factory image was
  disassembled and run in emulation, and every register traced from the Modbus handler to the
  RAM it is served from, and from there to the front-panel screen (HMI or LCD) that shows the
  same value, with its unit, scale and option text.
* **Each field rated per model.**  Every field gets a confidence rating on each model from that
  evidence (very high, high, medium, low, conflict).  One model's rating is never evidence for
  another.  Only fields rated **high** or **very high** on a model are published to Home Assistant.
  The XR 60 and GridBOSS have no screen to trace, so EG4's own app, Monitor Center or manual take its
  place there.

Every register entity carries a `via:` link to its doc in
[`docs/wiring/ARM-UART5-dongle/`](https://github.com/jsharkey/lxp-firmware/tree/main/docs/wiring/ARM-UART5-dongle),
where the evidence for it is laid out: the sources and page numbers, the firmware trace
(functions and RAM addresses), the screen path, and the rating.  So any value in these configs
can be checked back to why it is what it is.  The rules for how registers become entities are in
[MAPPING.md](docs/MAPPING.md), and the lxp-firmware commit each config matches is its
`analysis-base`.

## More details

How each model's config is laid out, how its entities are named, and what differs between
models is in [DETAILS.md](docs/DETAILS.md).  What changed in each version is in
[CHANGELOG.md](docs/CHANGELOG.md).
