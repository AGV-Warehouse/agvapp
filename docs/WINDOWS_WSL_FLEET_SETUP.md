# Run the fleet stack on a Windows PC (WSL2) for a live robot test

This guide covers running the Fleetserver stack (portal, gateway, openTCS 7.5 and
the MQTT broker) on a Windows PC that is wired into the robot's network, so the
fleet portal can be tested against the real robot. The full deployment reference
is `Fleetserver/fleet_integration/HEADLESS.zh-CN.md`. This guide covers only the
Windows-specific parts.

Nothing in these steps enables a vehicle or moves the robot. openTCS starts with
an empty model, and the robot bridge stays `commissioned: false`.

## What the PC needs

- Windows 11 22H2 or newer (for WSL mirrored networking; for Windows 10 see the end of this guide).
- About 10 GB free on C: and 4 GB of RAM to spare. openTCS is Java, so it is the heaviest part.
- Ethernet on the robot's LAN, with an address on **192.168.1.x**, the same subnet as the Jetson.
- Inbound TCP **8883** reachable from the robot (MQTT/TLS) and **443** reachable from the
  browsers that open the portal.

The Fleetserver scripts refuse to run directly on Windows; they run inside WSL2.

## 1. Confirm the PC is on the robot's network

PowerShell:

```powershell
ipconfig
```

The **Ethernet adapter**'s IPv4 address must be `192.168.1.x`. This guide calls that
address `<PC-IP>`. If the address is on a different subnet, the robot cannot reach the
broker; fix the network before continuing.

## 2. Install Ubuntu in WSL

In **PowerShell as Administrator**:

```powershell
wsl --install -d Ubuntu-24.04
```

Reboot if asked, then open Ubuntu and create a user.

## 3. Give WSL the PC's real address and open the ports

WSL's default NAT networking hides its ports from the LAN. Mirrored mode shares the
PC's own address with WSL, so `<PC-IP>:8883` reaches the broker.

Create `C:\Users\<you>\.wslconfig` containing:

```ini
[wsl2]
networkingMode=mirrored
```

Then, in **PowerShell as Administrator**:

```powershell
# Let inbound connections reach WSL (the GUID is the fixed WSL VM creator id).
Set-NetFirewallHyperVVMSetting -Name '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -DefaultInboundAction Allow
New-NetFirewallRule -DisplayName "Fleet HTTPS 443" -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow
New-NetFirewallRule -DisplayName "Fleet MQTT 8883" -Direction Inbound -Protocol TCP -LocalPort 8883 -Action Allow
wsl --shutdown
```

Reopen Ubuntu and check that it sees the same address:

```bash
ip -4 addr | grep 192.168.1
```

## 4. Install Docker and clone the repositories (in Ubuntu)

```bash
sudo apt update && sudo apt install -y git gh python3 openssl
gh auth login        # Fleetserver is a private repository
cd ~
git clone -b develop https://github.com/AGV-Warehouse/Fleetserver.git
git clone -b develop https://github.com/AGV-Warehouse/agvapp.git
cd Fleetserver
sudo bash fleet_integration/install-docker-ubuntu.sh "$USER"
```

Close and reopen Ubuntu so your user picks up the `docker` group.

- The agvapp checkout must sit next to Fleetserver and be named exactly `agvapp`.
  `tools/package_web.py` reads `../agvapp/web-assets.json` from that fixed path.
- Use either Docker Engine inside Ubuntu (the script above) or Docker Desktop for
  Windows with WSL integration, not both. If `docker` already works in Ubuntu, the script
  leaves it as is.

## 5. Generate credentials and start the stack

Replace `<PC-IP>` with the address from step 1:

```bash
cd ~/Fleetserver
python3 fleet_integration/prepare-headless.py --host <PC-IP> --bind <PC-IP> --web-source ../agvapp
docker compose --env-file fleet_integration/.env -f fleet_integration/compose.headless.yaml up --build -d
python3 tools/smoke_headless.py --url https://<PC-IP>
```

`prepare-headless.py` creates these files, all git-ignored:

| File | What it is |
|---|---|
| `fleet_integration/.env` | `FLEET_API_KEY` (the portal control key), the openTCS key, and the MQTT passwords for `opentcs` and `AGV-01` |
| `fleet_integration/certs/ca.crt` | The local CA. Browsers and the robot trust this file. |
| `fleet_integration/secrets/` | The CA private key, broker passwords and ACL. Keep these on the PC; never copy them elsewhere. |

The certificate is issued for `<PC-IP>`. If the PC's address changes, the robot and
browsers reject it. Reserve the address in the router's DHCP settings.

## 6. Open the portal

From any machine on the LAN, open `https://<PC-IP>/`. Either install `ca.crt` as a
trusted CA on that machine, or accept the certificate warning for a quick test. To log in
as operator, enter the control key:

```bash
grep FLEET_API_KEY ~/Fleetserver/fleet_integration/.env
```

An empty openTCS model and zero vehicles is the correct state at this point.

## Day to day

```bash
cd ~/Fleetserver
docker compose --env-file fleet_integration/.env -f fleet_integration/compose.headless.yaml ps
docker compose --env-file fleet_integration/.env -f fleet_integration/compose.headless.yaml logs --tail=100
docker compose --env-file fleet_integration/.env -f fleet_integration/compose.headless.yaml down   # stop; data kept
```

Never run `down -v`: it deletes the ledger, the openTCS model and the broker data.
WSL stops when no Ubuntu window is open and nothing keeps it alive. Leave an Ubuntu
window open during a test session.

## Next: connect the robot

These steps happen on the Jetson. They are summarised here; the full procedure is
in `Fleetserver/fleet_integration/README.md` ("Robot: build and commission
separately") and `linorobot-new` TESTING.md §26–29.

1. Build the pinned `vda5050_core` and `linorobot2_fleet_bridge` from the
   `linorobot-new` branch that merges main into develop.
2. Copy `ca.crt` to the Jetson. Write a robot config from `bridge.yaml` with
   `mqtt_broker: ssl://<PC-IP>:8883`, `serial_number: AGV-01` and the measured
   `physical_height_m`. Set `FLEET_MQTT_USERNAME=AGV-01`, `FLEET_MQTT_PASSWORD`
   (from `.env`) and `FLEET_MQTT_CA`.
3. Stop the autostart navigation (`sudo systemctl stop agv-navigation`). The fleet
   launch runs its own Nav2, and two must never run together. Keep `agv-bringup`
   running and launch with `start_hardware:=false`.
4. In the portal's map editor, import the robot's saved map, then draw points, straight
   paths and the AGV-01 vehicle, and publish the model to openTCS.

The robot will connect, report its position and accept orders, but **it will not
drive**. The bridge allows motion only when `/battery_state` and
`/fleet/safety_state` are fresh. Nothing on the robot publishes either yet, and the
safety state must come from a real e-stop source, not a placeholder.

## Windows 10 (no mirrored networking)

Mirrored networking needs Windows 11. On Windows 10, WSL has its own internal address,
and Windows has to forward ports to it:

```bash
ip -4 addr show eth0 | grep inet      # the WSL address, call it <WSL-IP>
python3 fleet_integration/prepare-headless.py --host <PC-IP> --bind <WSL-IP> --web-source ../agvapp
```

PowerShell as Administrator:

```powershell
netsh interface portproxy add v4tov4 listenaddress=<PC-IP> listenport=443  connectaddress=<WSL-IP> connectport=443
netsh interface portproxy add v4tov4 listenaddress=<PC-IP> listenport=8883 connectaddress=<WSL-IP> connectport=8883
```

The WSL address changes after every `wsl --shutdown` or reboot. When it changes,
delete and re-add both forwards. `prepare-headless.py` also refuses a changed
`--bind`; update `HOST_BIND` in `.env` to the new WSL address by hand.
