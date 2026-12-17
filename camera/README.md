# Baby Log camera

Shows a self-hosted baby-camera stream on an admin-only **Camera** tab inside Baby Log, with pinch-to-zoom. This covers the piece that lives next to your stream. It assumes you already have the camera's video reaching [go2rtc](https://github.com/AlexxIT/go2rtc) on a local machine (for example a Nanit rerouted into go2rtc on a Raspberry Pi) and a way to reach that machine from the internet (a Cloudflare tunnel).

## How access is enforced

The camera is tied to your Baby Log **admin** role, not a separate login:

1. In Baby Log, the **Camera** tab shows only when your device's role is `admin`.
2. Opening it calls the Apps Script action `cameraToken`, which is wrapped in `requireAdmin_`. A member device is refused server-side, exactly like the "invite" and "manage people" actions.
3. Apps Script returns a short-lived token signed with HMAC-SHA256 using a secret only it and the gate hold.
4. The app loads the stream through the **auth gate** (`gate/server.js`), which verifies the token's signature and expiry on every request before proxying to go2rtc. No valid token means `403`.

Why this is safe:

- A member cannot get a token (Apps Script refuses non-admins).
- A stranger who finds the gate's URL gets `403` (no signed token).
- Tokens expire (default 1 hour); a leaked URL stops working quickly.
- The secret lives only in Apps Script and on the gate, never in the browser, so the public repo is fine.
- go2rtc is bound to localhost; only the gate can reach it.

The gate serves its own player (`gate/player.html`), which pulls go2rtc's version-matched WebRTC component through the gate and adds pinch-to-zoom and pan. The video never flows over the Cloudflare tunnel: WebRTC media goes directly to the machine (see "Remote viewing" below), so this stays within Cloudflare's terms.

```
Baby Log (admin) --cameraToken--> Apps Script (requireAdmin_)
     |  token
     v
nanit.d11l.pro --> Cloudflare tunnel --> auth gate :8099 --(verifies token)--> go2rtc :1984 (localhost)
```

## Setup

### 1. Make a shared secret

```
openssl rand -hex 32
```

Use the same value in steps 2 and 3.

### 2. Apps Script

1. In the Baby Log sheet: **Extensions > Apps Script**.
2. **Project Settings** (gear) **> Script Properties > Add script property**: name `CAMERA_SECRET`, value the secret from step 1.
3. Redeploy the web app so the new `cameraToken` action is live: **Deploy > Manage deployments >** edit the active deployment **> Version: New version > Deploy**. (Keep the same deployment so the `/exec` URL does not change.)

### 3. The auth gate (on the machine running go2rtc)

Copy the `gate/` folder from this repo to your stream machine, next to your go2rtc setup. If you followed the Raspberry Pi path, that is alongside `~/nanit`:

```
# from this repo, on your workstation
scp -r camera/gate devin@<pi-ip>:~/nanit/gate
```

On the machine, create `~/nanit/gate/.env` from the example and fill in the secret:

```
cd ~/nanit/gate
cp .env.example .env
# edit .env: CAMERA_SECRET=<same secret>, GO2RTC_ORIGIN=http://127.0.0.1:1984, STREAM_NAME=nanit
```

Add the gate to your `~/nanit/docker-compose.yml` services:

```yaml
  camera-gate:
    build: ./gate
    container_name: camera-gate
    restart: unless-stopped
    network_mode: host
    env_file: ./gate/.env
```

Start it:

```
cd ~/nanit && docker compose up -d --build camera-gate
curl -s localhost:8099/healthz   # -> ok
curl -s -o /dev/null -w '%{http_code}\n' localhost:8099/   # -> 403 (no token, as expected)
```

### 4. Lock go2rtc to localhost

So nothing but the gate can reach go2rtc, bind its API to loopback. In `~/nanit/go2rtc/go2rtc.yaml`:

```yaml
api:
  listen: "127.0.0.1:1984"
```

Then `docker compose up -d go2rtc`. (After this, direct `PI_IP:1984` viewing on the LAN no longer works; view through the gate instead.)

### 5. Point the tunnel at the gate

In the Cloudflare tunnel for `d11l.pro`, set the public hostname `nanit.d11l.pro` to service `HTTP` `http://<pi-ip>:8099` (the gate), not go2rtc. If you had an earlier hostname pointing at `:1984`, change it to `:8099`.

You do not need Cloudflare Access on this hostname: the gate's token check is the gate. Access would add a second, redundant login.

### 6. Baby Log client

In `config.js`, set `cameraUrl` to the gate's public hostname (already set to `https://nanit.d11l.pro`), commit, and let GitHub Pages deploy.

### 7. Check it

- On an **admin** phone: the camera icon appears in the header; tap it and the stream loads, pinch to zoom.
- On a **member** phone: no camera icon, and if they somehow call the action they get "Only managers can open the camera."
- In a private browser at `https://nanit.d11l.pro/`: `403 Forbidden`.

## Remote viewing (away from home)

On your home Wi-Fi, nothing else is needed. To watch from outside, WebRTC media must reach your phone directly (it does not use the tunnel). Forward port `8555` TCP and UDP to the stream machine in your router, and give go2rtc a STUN candidate so it advertises your public address:

```yaml
webrtc:
  listen: ":8555"
  candidates:
    - stun:8555
```

The tunnel still carries only the player page and the tiny signalling, which keeps video off Cloudflare's network.

**Dynamic public IP (e.g. Verizon Fios):** `stun:8555` handles this for you. On each connection go2rtc asks a public STUN server for its current public IP and advertises that, so when your ISP changes the IP, the next viewer just gets the new one. You do not need dynamic DNS or an IP updater. The only static pieces are the Pi's reserved LAN IP and the eero forward rule pointing at it, neither of which changes when the public IP does.

This path only works on a forwardable public IP, not CGNAT. Verizon Fios normally issues a real public IPv4, so a port forward works; if `curl -s https://api.ipify.org` on the Pi matches the WAN IP eero reports and that IP is not in `100.64.0.0/10`, you are forwardable.

## Token lifetime

`CAMERA_TTL_SEC` in `apps-script/Code.gs` (default 3600) sets how long a token is valid. While the Camera tab is open, Baby Log fetches a fresh token about two minutes before the old one lapses and reloads the frame, so a reconnect always has a valid token. Shorter is more secure but reloads the frame more often; longer means a leaked URL is usable longer.

## Rotating the secret

Generate a new secret, update `CAMERA_SECRET` in both Apps Script (Script Properties) and `~/nanit/gate/.env`, redeploy the Apps Script web app, and `docker compose up -d camera-gate`. Any tokens already out stop working.

## What was tested, and what you confirm on-device

- Verified here: the gate returns `403` without a token, serves the player for a valid token, and rejects expired, tampered, and wrong-secret tokens; the Apps Script signer and the gate verifier agree (same HMAC/base64url scheme); all files parse.
- Confirm on your phone: live WebRTC playback and the pinch-to-zoom gesture, which need a real camera and a touchscreen and could not be exercised here.

Do not rely on this as your only monitor. A self-hosted stream can freeze without an alert, so keep the camera's own app for alarms.
