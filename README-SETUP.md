VPN Website (WireGuard) — Complete Package
=========================================

This archive contains a ready-to-run project that implements:
 - A WireGuard VPN server (linuxserver/wireguard)
 - A Node.js API and minimal web UI to register/login, accept a one-time Stripe payment (£7.99), and create WireGuard clients
 - JWT authentication for protected endpoints
 - Stripe Checkout + webhook to mark users as 'paid' (lifetime access)
 - nginx to serve the frontend and act as reverse-proxy (TLS using Let's Encrypt certs from the host)

Files included
--------------
vpn-site/
  docker-compose.yml        # Compose with host-network mode (simple)
  .env.example
  README-SETUP.md           # (this file)
  nginx/default.conf
  web/index.html
  web/app.js
  api/Dockerfile
  api/package.json
  api/server.js
  api/wg-client-gen.sh
  api/data/                 # runtime DB and generated confs (empty in archive)
  wireguard/                # wireguard config will be created here by the image

Overview / Design decisions
---------------------------
- For simplicity and to make WireGuard control (wg set / wg-quick) reliable from the API, this compose uses **network_mode: host** for wireguard, api and nginx. That allows the API to use kernel WireGuard tools and to restart the interface when needed.
- All secrets are read from environment variables. Do **not** check your secrets into git. Use `.env` or Docker secrets in production.
- The API stores users + clients in a lightweight SQLite DB at `api/data/db.sqlite`.
- The system uses Stripe Checkout for payments; you must create a one-time Price in your Stripe Dashboard for £7.99 and use its Price ID.

Important security note (read before you run)
---------------------------------------------
- `network_mode: host` reduces container network isolation. This is the simplest way to ensure `wg` & `wg-quick` work, but it increases the attack surface. For production, consider running the API on the host with strict permissions or carefully using Docker capabilities and host mounts.
- Never expose your `JWT_SECRET` or `STRIPE_SECRET_KEY` publicly.
- The API executes system commands (wg, wg-quick). Only run this on a machine you control and understand.
- "Lifetime" product has legal and refund/consumer protections implications. Consider how you'll handle refunds or support.

Step-by-step setup (detailed)
----------------------------

Section A — Prepare your Linux host (Ubuntu 22.04+ recommended)
1. Update & install Docker + Docker Compose plugin:
   ```bash
   sudo apt update
   sudo apt install -y ca-certificates curl gnupg lsb-release
   # install Docker
   sudo mkdir -p /etc/apt/keyrings
   curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
   echo      "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu      $(lsb_release -cs) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
   sudo apt update
   sudo apt install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
   sudo systemctl enable --now docker
   ```

2. Install certbot (for Let's Encrypt TLS certificates):
   ```bash
   sudo apt install -y certbot
   ```

3. Open firewall ports:
   - UDP 51820 for WireGuard
   - TCP 80 and 443 for HTTP/HTTPS
   Example with `ufw`:
   ```bash
   sudo ufw allow 51820/udp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   ```

Section B — Transfer this package to the server
1. On your local machine download the ZIP you received from me (vpn-site.zip).
2. Upload to the server with scp (example):
   ```bash
   scp vpn-site.zip user@your.server.ip:/home/user/
   ```
3. SSH into the server and unzip:
   ```bash
   ssh user@your.server.ip
   cd ~
   unzip vpn-site.zip -d vpn-site
   cd vpn-site
   ```

Section C — Configure environment and Stripe
1. Copy `.env.example` to `.env` and edit it:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Fill in:
   - SERVERURL -> your domain (e.g. vpn.example.com)
   - JWT_SECRET -> generate securely: `openssl rand -hex 32`
   - STRIPE_SECRET_KEY -> from your Stripe Dashboard (test or live)
   - STRIPE_PRICE_ID -> create a Product "VPN lifetime" in Stripe and create a **one-time Price** for £7.99 -> copy the price id (price_xxx)
   - STRIPE_WEBHOOK_SECRET -> after adding webhook in Stripe Dashboard (see below)
   Save file.

2. Create the Stripe webhook:
   - In Stripe Dashboard > Developers > Webhooks > Add endpoint
   - URL: `https://YOUR_DOMAIN/api/webhook` (must be HTTPS in production)
   - Events: `checkout.session.completed`
   - Copy the Signing Secret (whsec_...) and set it as `STRIPE_WEBHOOK_SECRET` in `.env`.

For local testing (optional) you can use Stripe test keys and `stripe listen --forward-to http://localhost:3000/api/webhook`.

Section D — Obtain TLS certificates (Let's Encrypt)
1. Ensure your DNS A record for `SERVERURL` points to this server's public IP.
2. Stop any service binding to 80 (e.g., existing nginx), then run:
   ```bash
   sudo certbot certonly --standalone -d your.vpn.domain --agree-tos -m you@example.com --non-interactive
   ```
   Certs will be created under `/etc/letsencrypt/live/your.vpn.domain/`.
3. The compose mounts `/etc/letsencrypt` into the nginx container so nginx will serve HTTPS.

Section E — Build & run (Docker Compose)
1. Build the API image and start containers:
   ```bash
   # From vpn-site/ directory
   docker compose build
   sudo docker compose up -d
   ```
   Because the compose uses `network_mode: host`, the containers share the host network. `docker compose up` must be run with sudo or by a user in the docker group.

2. Inspect `./wireguard/config` after the wireguard container first initializes — the linuxserver/wireguard image will create server private/public keys and the server config (wg0.conf). Example:
   ```bash
   ls -la wireguard/config
   cat wireguard/config/wg0.conf
   ```
   Look for the server's Address line (e.g. `Address = 10.13.13.1/24`) — when creating clients, use addresses in the same subnet (e.g. `10.13.13.10/32`).

Section F — Register, pay, and create a client
1. Visit `https://your.vpn.domain/` in your browser.
2. Register an account and log in.
3. Click Pay. You will be redirected to Stripe Checkout. Complete payment with cards:
   - For testing in Stripe test mode, use the test card `4242 4242 4242 4242` with any future expiry and CVC.
4. After successful checkout, Stripe will redirect back to the site. The server relies on the Stripe **webhook** (`/api/webhook`) to mark the user as `paid` in the database. If you used Stripe Dashboard webhooks set with your domain, the webhook will fire automatically. If testing locally use `stripe listen`.
5. Once the account is marked paid (you can confirm by reloading the UI or calling `/api/me`), create a WireGuard client: provide a name and an unused address (e.g. `10.13.13.10/32`).
6. Download the generated client `.conf` or scan the QR code with a WireGuard mobile app.

Section G — Revoke a client
- In the UI there is a revoke endpoint (button in the basic UI). Removing a peer will run `wg set wg0 peer <pubkey> remove` or fallback to editing the server config and restarting `wg-quick`.

Section H — TLS renewal
- Certbot will renew certificates automatically. To be safe, create a cron:
  ```bash
  sudo crontab -e
  # add line:
  0 3 * * * certbot renew --quiet --deploy-hook "docker compose -f /path/to/vpn-site/docker-compose.yml restart vpn-nginx"
  ```

Backups & maintenance
- Backup `./wireguard/config` and `./api/data/db.sqlite` regularly.
- To upgrade the API code:
  ```bash
  docker compose build api
  docker compose up -d
  ```

Troubleshooting tips
- If the API fails to run `wg` commands: ensure `wireguard-tools` is installed inside the API image (Dockerfile includes it) and that `network_mode: host` is used so the container can access the host kernel interface.
- If Stripe webhook does not mark user paid, check Stripe Dashboard → Events for delivery errors and ensure `STRIPE_WEBHOOK_SECRET` matches the dashboard secret.
- If nginx fails to start because port 80/443 are in use, stop the conflicting service (e.g., `sudo systemctl stop nginx`) or adapt the compose to not use host networking for nginx and use proper Docker networking.

Legal/Payment note
- You are responsible for payment processing, refunds, and legal compliance for selling services. Ensure your Stripe account is configured correctly for GBP payouts.

Files (what's inside)
---------------------
All files are included in this package and are intended to be used as-is, with the required environment variables in `.env` after your edits.

If you want, after you deploy I can:
 - produce a hardened production `docker-compose.prod.yml` that uses Docker secrets and removes `network_mode: host`,
 - add email verification and password reset flows,
 - produce an admin panel for user management,
 - or create a smaller example that runs the API on the host (no containers) if you prefer.

Good luck — the ZIP is below. Follow the README-SETUP.md step-by-step. If you get stuck paste terminal output here and I’ll help debug.
