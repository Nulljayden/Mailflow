# Mailflow

A complete, self-hosted email server in **one container**: receiving and sending mail, spam filtering, a Gmail/Outlook-style webmail, an admin panel, single sign-on for every user, automatic certificates, and dynamic-DNS support for home connections.

You run one container, open it in a browser, and a **step-by-step setup wizard** takes you through domain, DNS, certificates, ports, SSO and sending. After that, everyone in your SSO gets an inbox.

| Inside the container | Job |
| --- | --- |
| **Postfix** | Sends and receives mail (SMTP) |
| **Dovecot** | Stores mailboxes, serves IMAP to phones and desktop apps, runs filters and auto-replies (Sieve) |
| **Rspamd** + Redis | Spam/virus-pattern filtering, DKIM + ARC signing, SPF/DKIM/DMARC checks on incoming mail |
| **Mailflow** (Node.js) | Setup wizard, webmail, admin panel, SSO login, app passwords, Let's Encrypt, DDNS, DNS automation |
| **cloudflared** | Optional built-in Cloudflare Tunnel for webmail |

All state lives in one volume (`/data`), so backups mean copying one folder.

---

## Features

**Webmail (for everyone)**
- Inbox, Starred, Snoozed, Sent, Drafts, Scheduled, Archive, Spam and Trash, plus your own folders and subfolders (drag and drop messages onto them)
- Conversation view, unread counts, list previews, paging, bulk select, keyboard shortcuts (press `?`)
- Search with operators: `from:` `to:` `subject:` `is:unread` `is:starred` `has:attachment` `before:` `after:` `larger:`. Search one folder or all mail
- Rich-text composer: formatting, colours, lists, links, quotes; attachments (drag and drop); Cc/Bcc; multiple drafts open at once
- **Recipient autocomplete from your SSO directory**: everyone on the server (and group addresses) shows up as you type, marked *Directory*. Your contacts and people you've emailed are suggested too
- Undo send (0–30 s), **schedule send**, **snooze**, auto-saved drafts, "forgot the attachment?" warning, high-importance flag, read receipts
- Reply, reply all, forward (with attachments), edit as new, show original, download `.eml`, print
- Privacy: remote images blocked until you allow them, email HTML rendered in a locked-down sandbox
- Sender verification badges: *Internal* for colleagues, *Verified sender* / *Unverified sender* from SPF/DKIM/DMARC, spam warnings, one-click unsubscribe
- Settings: display name, signature, dark mode, density, reading pane, out-of-office auto-reply with dates, forwarding, **server-side filters** (these also run for mail read on your phone), send-as aliases, **new-mail notifications on phones and computers even when Mail is closed**
- Contacts: personal address book with vCard/CSV import and export, plus a company directory
- Works on phones (responsive layout)

**Mail apps**
- IMAP/SMTP for Outlook, Thunderbird, Apple Mail, iOS, Android, etc. through **app passwords** (SSO passwords never touch mail apps)
- One-tap **iPhone/iPad/Mac setup profile**
- Auto-configuration for Thunderbird (autoconfig) and Outlook (autodiscover)

**Admin panel**
- Setup wizard (re-runnable) and a go-live checklist
- Works directly on 80/443, through a **Cloudflare Tunnel**, or behind your reverse proxy; every port can be moved when other containers already use it
- Users (auto-created on first SSO login, or ahead of time / via LDAP sync), quotas, admin rights, disable/delete
- Aliases and **group addresses** (e.g. `team@` delivers to several people, members can send as it), catch-all
- **DNS page**: every record you need, with live green/red checks, and an "Apply all to Cloudflare" button
- **Deliverability page**: outbound port 25 test, reverse DNS (PTR) check, blacklist check, test email
- Mail queue viewer, service health, certificate and DDNS status

**Security and deliverability**
- DKIM signing (2048-bit, a key per domain), SPF, DMARC, ARC, MTA-STS, TLS reporting
- TLS everywhere (TLS 1.2+), Let's Encrypt with HTTP or Cloudflare DNS challenge, hot-reloaded on renewal
- Not an open relay; users can only send as their own addresses and aliases
- Strips your home/mobile IP from mail sent through mail apps
- Spam goes to the Spam folder; "Report spam" / "Not spam" trains the filter

---

## Quick start

### 1. Start it

```bash
mkdir mailflow && cd mailflow
```

```bash
curl -fsSLO https://raw.githubusercontent.com/nulljayden/mailflow/main/docker-compose.yml
```

```bash
docker compose up -d
```

(Or clone the repo and use its `docker-compose.yml`. If the repository is private, run `docker login ghcr.io` first or build locally by switching `image:` to `build: .`.)

If ports 80/443 (or any other) are already taken by another container, see [Ports](#ports-and-multiple-containers) **before** starting.

### 2. Get the setup code

```bash
docker compose logs mailflow | grep -A2 "Setup code"
```

On TrueNAS / Portainer / Unraid, open the container's log and look for **Setup code**.

### 3. Follow the setup wizard

Open `http://<your-server's-LAN-IP>/` in a browser (or `https://...:443`, accept the temporary certificate warning), enter the code, and the wizard walks you through:

| Step | What it sets up |
| --- | --- |
| Your domain | `example.com`, the mail hostname (`mail.example.com`), extra domains, mailbox limits |
| Webmail access | **Directly** (this container serves HTTPS), **Cloudflare Tunnel** (built in, or your own cloudflared), or **your own reverse proxy** |
| DNS & your IP | Cloudflare (Mailflow creates every DNS record and keeps your IP updated) or another provider (static IP / DDNS update URL) |
| Certificates | Let's Encrypt via Cloudflare DNS or port 80, your own certificate, or self-signed for testing |
| Ports & router | A port-forwarding table for your router, and `.env` lines if you need different ports |
| Sign-in (SSO) | Shows the exact redirect URI, step-by-step help for Authentik / Keycloak / Authelia, and a **Test connection** button |
| Sending mail | Direct or through a relay (presets for SMTP2GO, Brevo, Amazon SES, Mailgun), with an outbound port-25 test and a relay login test |
| Review & apply | Saves to `data/config/settings.json` and restarts the services (~20 s) |

Each step has test buttons that check things for real before you continue (tunnel token, Cloudflare token and zone access, SSO discovery, port 25, relay login, whether your hostname points at your IP).

### 4. Sign in and finish the checklist

Open the webmail address the wizard shows and sign in with SSO. The first admin lands on **Admin → Setup**, a go-live checklist: SSO, tunnel connection, DNS records, certificate, sending, test email. Everything green = done.

You can re-open the wizard any time from **Admin → Setup → Change server settings**. If SSO ever breaks and nobody can sign in, open `https://<webmail>/#/setup` and use the setup code (`docker exec mailflow cat /data/secrets/setup.token`).

### Prefer config files?

Everything the wizard does can also be set as environment variables in `.env` (see [`.env.example`](.env.example)). Anything set there wins and shows as **locked** in the wizard.

---

## Cloudflare Tunnel

Use it when you don't want to (or can't) forward 80/443, or another container already uses them.

- **Webmail needs its own name**, e.g. `webmail.example.com`. The mail hostname (`mail.example.com`) must keep pointing straight at your IP with a grey-cloud (DNS only) record, because mail apps and other mail servers connect to it on mail ports, which a tunnel can't carry.
- **Mail ports still need forwarding** on your router: 25, 465, 587, 993. Cloudflare's tunnel only carries web traffic.
- **Built-in cloudflared**: create a tunnel in Zero Trust → Networks → Tunnels, paste its token into the wizard. Mailflow runs it inside the container.
  If your Cloudflare API token also has **Account → Cloudflare Tunnel → Edit**, Mailflow adds its public hostnames to the tunnel (keeping your other routes) and creates the proxied DNS records itself. Otherwise add these public hostnames to the tunnel by hand, all pointing to `http://localhost:8080`:
  `webmail.example.com`, `mta-sts.example.com`, `autoconfig.example.com`, `autodiscover.example.com`.
- **Your own cloudflared container**: same hostnames, service `http://mailflow:8080` (same Docker network) and uncomment the 8080 port in `docker-compose.yml` if cloudflared runs elsewhere.
- **Certificate for mail**: use *Let's Encrypt using Cloudflare DNS* (no port 80 needed).

---

## Ports and multiple containers

`docker-compose.yml` publishes each port on the host **with the same number the container listens on**, so one line in `.env` moves both sides. Create `.env` next to `docker-compose.yml`:

```env
# example: NPM already has 80/443, another mail container has 25/993
HTTP_PORT=8088
HTTPS_PORT=8443
SMTP_PORT=2525
IMAPS_PORT=10993
```

Then `docker compose up -d`. The wizard's **Ports & router** step generates these lines for you.

| Variable | Default | Notes |
| --- | --- | --- |
| `SMTP_PORT` | 25 | Host port can be anything, but your **router must forward internet port 25** to it: other mail servers only ever use 25 |
| `SUBMISSIONS_PORT` | 465 | Mail apps sending (SSL/TLS) |
| `SUBMISSION_PORT` | 587 | Mail apps sending (STARTTLS) |
| `IMAPS_PORT` | 993 | Mail apps reading |
| `HTTP_PORT` | 80 | First-run setup, Let's Encrypt HTTP check, redirect. Let's Encrypt always arrives on internet port 80, so if 80 is taken use the Cloudflare DNS challenge |
| `HTTPS_PORT` | 443 | Webmail in direct mode |
| `PROXY_HTTP_PORT` | 8080 | Webmail for a tunnel or reverse proxy |
| `SIEVE_PORT` | 4190 | ManageSieve (optional) |

If your router forwards a **different internet port** (e.g. internet 993 → host 10993), set the port mail apps should use in the wizard (or `PUBLIC_IMAPS_PORT`, `PUBLIC_SUBMISSIONS_PORT`, `PUBLIC_SUBMISSION_PORT`, `PUBLIC_HTTPS_PORT`). Auto-configuration, the iPhone profile and the settings page then hand out the right numbers.

On TrueNAS / Portainer / Unraid without compose: set the same number on both sides of the port mapping and add the matching variable to the container's environment. Or, simply map a different host port to the default container port (e.g. host 2525 → container 25) without setting anything.

Avoid 8081 for `PROXY_HTTP_PORT`: the container uses it internally.

---

## Home internet, dynamic IPs and landing in the inbox

Being honest: a perfectly configured server on a **residential IP** will still be rejected or spam-foldered by Gmail, Outlook and Yahoo much of the time. They distrust home IP ranges (Spamhaus PBL), most home connections have no matching reverse DNS, and many ISPs block outbound port 25 entirely. No configuration on your side fixes that.

**The fix is an outbound relay ("smarthost")**: your server still receives directly, but sends through a provider with a clean, reputable IP.

```env
RELAY_HOST=mail.smtp2go.com
RELAY_PORT=587
RELAY_USER=...
RELAY_PASSWORD=...
RELAY_SPF_INCLUDE=spf.smtp2go.com
```

| Provider | Free tier (roughly) | Relay host | SPF include |
| --- | --- | --- | --- |
| SMTP2GO | 1,000/month | `mail.smtp2go.com` | `spf.smtp2go.com` |
| Brevo | 300/day | `smtp-relay.brevo.com` | `spf.brevo.com` |
| Amazon SES | cheap, pay per use | `email-smtp.<region>.amazonaws.com` | `amazonses.com` |
| Mailgun | trial | `smtp.mailgun.org` | `mailgun.org` |

Verify your domain in the relay's dashboard (they may ask for their own DKIM CNAMEs too; adding them is fine). Mailflow still signs everything with your own DKIM key, so DMARC passes either way.

**What the DDNS support does for you**
- Watches your public IP (every 5 minutes by default) and shows it in the admin panel
- `DDNS_PROVIDER=cloudflare` keeps the `A` record of your mail hostname updated; `DDNS_PROVIDER=url` calls any update URL (No-IP, Dynu, FreeDNS, DuckDNS…) with `{ip}` substituted
- The SPF record uses `mx` instead of a fixed IP, so it stays valid when your IP changes
- Let's Encrypt's own self-check is skipped, so validation works on routers without NAT loopback, and the Cloudflare DNS challenge needs no open port 80
- The Deliverability page tells you whether port 25 is blocked, whether your PTR matches, and whether your IP is on a blacklist

If your ISP also blocks **inbound** port 25, you need a small VPS or a mail-forwarding service in front. That's outside what one container on a home line can solve.

---

## New mail notifications

After signing in, Mail asks once: **Get notified about new mail?** Click **Turn on notifications** and allow it when the browser asks. From then on that device gets a pop-up for each new message (sender and subject), even when the Mail tab is closed. Clicking it opens the message. Each person turns it on per device; everything is also in **Settings → General → New mail notifications** (turn off, send a test, hide the subject on lock screens, remove old devices).

Requirements:
- Open Mail on its real **https://** address with a valid certificate (Let's Encrypt, Cloudflare Tunnel or your reverse proxy). Browsers don't allow notifications on plain `http://` or an IP address.
- **iPhone / iPad (iOS 16.4+):** open Mail in Safari, tap **Share → Add to Home Screen**, then open it from the Home Screen icon and turn notifications on there. Mail shows these steps itself.
- **Android, Windows, Mac, Linux:** works in Chrome, Edge, Firefox and Safari. The browser needs to be running in the background (it normally is).
- The container needs normal outbound HTTPS to the browser makers' push services (Google, Mozilla, Apple, Microsoft). Messages are end-to-end encrypted: those services only see an encrypted blob.

Mail checks for new messages every 15 seconds, so a notification shows up within about that long.

---

## Mail apps (phones, Outlook, Thunderbird)

Users go to **Settings → Mail apps & devices**:
- **Create app password** gives a password for one device. Revoke it any time.
- **One-tap setup for iPhone / iPad / Mac** downloads a profile with everything filled in.
- Most apps only need the email address and the app password (auto-configuration). Manual settings: IMAP `mail.example.com:993` SSL/TLS, SMTP `mail.example.com:465` SSL/TLS (or 587 STARTTLS), username = full email address.

---

## Users, groups and the directory

- **Signing in creates the mailbox.** Anyone who can sign in through your SSO (optionally restricted with `OIDC_ALLOWED_GROUP`) gets `username@MAIL_DOMAIN`.
- Mail for someone who hasn't signed in yet is rejected unless the mailbox exists. Either add them in **Admin → Users**, or set the `LDAP_*` options so everyone in your directory (Authentik LDAP outpost, lldap, Keycloak, FreeIPA, AD) gets a mailbox automatically. People removed from LDAP are disabled; their mail is kept.
- Everyone with a mailbox appears in the **Directory** and in compose autocomplete.
- **Admin → Aliases & groups**: `info@` to one person, `team@` to several (shown as a group in autocomplete; members can send as it), `*@example.com` catch-all. `postmaster@`, `abuse@`, `dmarc-reports@`, `tls-reports@` go to admins automatically.
- Admins: members of `OIDC_ADMIN_GROUP`, or users listed in `ADMIN_USERS`. If neither is set, the first person to sign in becomes admin.

---

## Running behind your own reverse proxy

Pick **My own reverse proxy** in the wizard (or `WEB_MODE=proxy` + `WEB_URL`). Webmail is then plain HTTP on `PROXY_HTTP_PORT` (8080) for Traefik / Nginx Proxy Manager / Caddy to forward to (`http://mailflow:8080` on the same Docker network). Mail ports (25/465/587/993) must still go straight to the container; reverse proxies don't carry SMTP/IMAP. For the mail certificate use the Cloudflare DNS challenge or put your proxy's certificate in `data/certs/` (manual mode).

---

## Backups, updates, logs

- **Back up** the `./data` folder: mailboxes (Maildir), `mailflow.db` (users, settings, contacts), `dkim/` (losing these breaks DKIM until DNS is updated), `certs/`, `secrets/`. Stopping the container first gives a perfectly consistent copy; a snapshot (ZFS/TrueNAS) while running is fine too.
- **Update**: `docker compose pull && docker compose up -d`. Configs are regenerated at every start from the wizard's settings (`data/config/settings.json`) and `.env`; your data is untouched.
- **Logs**: `docker compose logs -f`. All services log to the container output.
- **Restore**: put the `data` folder back and start the container.

`/data` layout: `config/settings.json` (wizard settings), `mail/<domain>/<user>/Maildir`, `mailflow.db`, `dkim/<domain>.mail.key`, `certs/`, `secrets/`, `postfix/` (queue), `redis/` (spam-filter learning), `generated/` (rebuilt automatically).

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Can't find the setup code | `docker exec mailflow cat /data/secrets/setup.token` |
| Log says "cannot listen on port …: another program or container already uses this port" | Change that port, see [Ports](#ports-and-multiple-containers) |
| Tunnel not connecting | Admin → Setup shows the status; the container log shows cloudflared's messages. Check the token, and that the container can reach the internet on port 7844 |
| "Single sign-on is unavailable" | The container must reach `OIDC_ISSUER` (try `docker exec mailflow curl -s $OIDC_ISSUER/.well-known/openid-configuration`). Check the redirect URI matches exactly. |
| Sign-in works but "not in the group that is allowed" | Add `groups` to the client's scopes and make sure the claim is sent. |
| Certificate stays self-signed | Admin → Overview shows the Let's Encrypt error. Usually the `A` record doesn't point at you yet or port 80 isn't forwarded. Use `ACME_STAGING=true` while experimenting (rate limits). |
| Outgoing mail sits in the queue | Admin → Mail queue shows the reason. "Connection timed out" on port 25 means your ISP blocks it: configure a relay. |
| Mail goes to Gmail/Outlook spam | Admin → Deliverability. Use a relay on residential IPs; check DNS is all green; send to mail-tester.com for a score. |
| Spam filter sees every sender as `172.x.x.x` | Your Docker setup hides client IPs (userland proxy). Use host networking (`network_mode: host`) or disable `userland-proxy` in Docker's `daemon.json`. |
| No notifications | Settings → General → New mail notifications → **Send a test**. "Blocked" means it was denied in the browser: the page explains how to unblock it. It must be the https address with a valid certificate. iPhone: only from the Home Screen icon. |
| Phone says password wrong | Use the full email address as username and an app password (not your SSO password). |

---

## Not included (yet)

- Calendar and contacts sync (CalDAV/CardDAV). Pairs well with a separate Radicale/Baïkal container.
- Gmail-style multiple labels per message (folders are used instead)
- Full-text search index (search uses IMAP search, fine for typical mailbox sizes)
- Training the spam filter when you move mail to Spam from a phone (the webmail buttons do train it)
- Two-factor authentication is handled by your SSO; app passwords are long random tokens

---

## Configuration reference

All options are in [`.env.example`](.env.example) with comments. The most important:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MAIL_DOMAIN` | – | Your email domain (required) |
| `MAIL_HOSTNAME` | `mail.$MAIL_DOMAIN` | Server hostname (MX, webmail, IMAP/SMTP) |
| `EXTRA_DOMAINS` | – | More domains, comma separated |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | – | SSO client |
| `OIDC_ADMIN_GROUP` / `ADMIN_USERS` | – | Who is admin |
| `OIDC_ALLOWED_GROUP` | – | Restrict who gets a mailbox |
| `OIDC_CHECK_ACCOUNTS` | `false` | Pause app passwords when the identity provider rejects an account (needs the `offline_access` scope) |
| `MAILBOX_NAMING` | `username` | `username` or `email` |
| `TLS_MODE` | `acme` | `acme`, `manual`, `selfsigned` |
| `ACME_CHALLENGE` | `http` | `http` or `cloudflare` |
| `RELAY_HOST` / `RELAY_PORT` / `RELAY_USER` / `RELAY_PASSWORD` / `RELAY_SPF_INCLUDE` | – | Outbound relay |
| `DDNS_PROVIDER` | `none` | `none`, `cloudflare`, `url` |
| `CLOUDFLARE_API_TOKEN` | – | DDNS, DNS challenge, automatic DNS records |
| `LDAP_URL` … | – | Optional directory sync |
| `DEFAULT_QUOTA_MB` | `10240` | Per-user quota (0 = unlimited) |
| `MAX_MESSAGE_SIZE_MB` | `50` | Largest attachment total |
| `DMARC_POLICY` | `quarantine` | Suggested DMARC policy |
| `MTA_STS_MODE` | `testing` | Switch to `enforce` once everything works |
| `WEB_MODE` | `direct` | `direct`, `tunnel` (Cloudflare Tunnel) or `proxy` (your reverse proxy) |
| `WEB_URL` | `https://$MAIL_HOSTNAME` | Webmail address (required for tunnel/proxy) |
| `CLOUDFLARE_TUNNEL_TOKEN` | – | Runs the built-in Cloudflare Tunnel |
| `SMTP_PORT` … `PROXY_HTTP_PORT` | standard | See [Ports](#ports-and-multiple-containers) |
| `ENABLE_IPV6` | `false` | Listen on IPv6 too |

## Development

```bash
cd app && npm install && npm run build
```

The backend is plain Node.js (`app/server`), the UI is React + Vite (`app/web`). Service configs are templates in `rootfs/etc/mailflow`, rendered by `rootfs/usr/local/bin/mailflow-entrypoint` at container start.

## Locked out?

Once an admin exists, the setup code from the first start stops working. If SSO breaks and no admin can sign in, run
`docker exec mailflow mailflow-recover` for a fresh setup code that works for one hour.
