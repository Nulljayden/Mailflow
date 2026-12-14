# Mailflow

A complete, self-hosted email server in **one container**: receiving and sending mail, spam filtering, a Gmail/Outlook-style webmail, an admin panel, single sign-on for every user, automatic certificates, and dynamic-DNS support for home connections.

You run one container, forward a few ports, point your DNS at it, and everyone in your SSO gets an inbox.

| Inside the container | Job |
| --- | --- |
| **Postfix** | Sends and receives mail (SMTP) |
| **Dovecot** | Stores mailboxes, serves IMAP to phones and desktop apps, runs filters and auto-replies (Sieve) |
| **Rspamd** + Redis | Spam/virus-pattern filtering, DKIM + ARC signing, SPF/DKIM/DMARC checks on incoming mail |
| **Mailflow** (Node.js) | Webmail, admin panel, SSO login, app passwords, Let's Encrypt, DDNS, DNS automation |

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
- Settings: display name, signature, dark mode, density, reading pane, out-of-office auto-reply with dates, forwarding, **server-side filters** (these also run for mail read on your phone), send-as aliases, desktop notifications
- Contacts: personal address book with vCard/CSV import and export, plus a company directory
- Works on phones (responsive layout)

**Mail apps**
- IMAP/SMTP for Outlook, Thunderbird, Apple Mail, iOS, Android, etc. through **app passwords** (SSO passwords never touch mail apps)
- One-tap **iPhone/iPad/Mac setup profile**
- Auto-configuration for Thunderbird (autoconfig) and Outlook (autodiscover)

**Admin panel**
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

### 1. Prerequisites

- A domain you control, e.g. `example.com`
- A host with Docker (TrueNAS SCALE, Unraid, Proxmox VM/LXC, any Linux box)
- An OIDC-capable SSO: Authentik, Keycloak, Authelia, Pocket ID, Zitadel, Kanidm…
- Ports you can forward on your router: **25, 465, 587, 993, 443** (and **80** unless you use the Cloudflare DNS challenge)

### 2. Create the SSO client

In your identity provider create an **OpenID Connect / OAuth2** application:

| Setting | Value |
| --- | --- |
| Client type | Confidential (has a client secret) |
| Redirect URI | `https://mail.example.com/auth/callback` |
| Post-logout redirect URI | `https://mail.example.com/` |
| Scopes | `openid profile email` (+ `groups` if you want the admin/allowed-group options) |

Provider notes:
- **Authentik**: Applications → Create with provider → OAuth2/OpenID. The issuer is `https://auth.example.com/application/o/<slug>/`. Groups come in the `groups` claim by default.
- **Keycloak**: Clients → Create → OpenID Connect, Client authentication **on**. Issuer: `https://kc.example.com/realms/<realm>`. Add a *Group Membership* mapper (token claim name `groups`, full group path **off**).
- **Authelia**: add a client under `identity_providers.oidc.clients` with `redirect_uris` above and scopes `openid profile email groups`. Issuer: `https://auth.example.com`.

Mailbox addresses are made from the SSO **username**: user `jayden` becomes `jayden@example.com`. (Set `MAILBOX_NAMING=email` to use the SSO email claim instead, if it's already on your domain.)

### 3. Configure and start

```bash
git clone https://github.com/nulljayden/mailflow.git && cd mailflow
```

```bash
cp .env.example .env
```

Edit `.env`; at minimum `MAIL_DOMAIN`, `MAIL_HOSTNAME`, the `OIDC_*` values and `ACME_EMAIL`. Every option is explained in the file. Then:

```bash
docker compose up -d
```

```bash
docker compose logs -f
```

The pre-built image comes from this repo's GitHub Actions (`ghcr.io/nulljayden/mailflow`). If the repository is private, either run `docker login ghcr.io` first or build locally by switching `image:` to `build: .` in `docker-compose.yml`.

### 4. Forward ports on your router / firewall

| Port | Needed for |
| --- | --- |
| 25 | Receiving mail from other servers (**required**) |
| 443 | Webmail and admin panel |
| 80 | Let's Encrypt HTTP challenge + redirect (skip with `ACME_CHALLENGE=cloudflare`) |
| 465, 587 | Phones / desktop apps sending mail |
| 993 | Phones / desktop apps reading mail |

### 5. DNS

Sign in at `https://mail.example.com` (the first sign-in may show a certificate warning until Let's Encrypt finishes; see below). Open **Admin → DNS records**. It lists every record with its exact value and checks them live:

| Record | Example |
| --- | --- |
| `A mail.example.com` | your public IP (DDNS keeps it updated) |
| `MX example.com` | `10 mail.example.com` |
| `TXT example.com` (SPF) | `v=spf1 mx ~all` (+ your relay's include) |
| `TXT mail._domainkey.example.com` (DKIM) | generated for you |
| `TXT _dmarc.example.com` | `v=DMARC1; p=quarantine; …` |
| MTA-STS, TLS-RPT, autoconfig, autodiscover, SRV | optional but recommended |

With `CLOUDFLARE_API_TOKEN` set, these are created for you on startup (and with the **Apply all to Cloudflare** button). Make sure the `mail` record is **DNS only (grey cloud)**: Cloudflare's proxy doesn't carry mail. Mailflow creates it that way.

Also ask your ISP / VPS provider to set the **reverse DNS (PTR)** of your IP to `mail.example.com`, unless you use a relay (next section).

### 6. Certificates

With `TLS_MODE=acme` the container starts with a temporary self-signed certificate, then requests a Let's Encrypt certificate once `MAIL_HOSTNAME` resolves to your IP. It covers the mail hostname plus `mta-sts.`, `autoconfig.` and `autodiscover.` names that point at you, and renews automatically. Postfix and Dovecot reload it without a restart. Check progress in **Admin → Overview → TLS certificate**.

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

If 443 is already taken by Traefik / Nginx Proxy Manager / Caddy:

```env
BEHIND_PROXY=true
PROXY_HTTP_PORT=8080
ACME_CHALLENGE=cloudflare   # IMAP/SMTP still need a certificate (or TLS_MODE=manual)
```

Publish `8080` instead of `443`/`80`, and point your proxy at `http://mailflow:8080`. Mail ports (25/465/587/993) must still go straight to the container; reverse proxies don't carry SMTP/IMAP.

---

## Backups, updates, logs

- **Back up** the `./data` folder: mailboxes (Maildir), `mailflow.db` (users, settings, contacts), `dkim/` (losing these breaks DKIM until DNS is updated), `certs/`, `secrets/`. Stopping the container first gives a perfectly consistent copy; a snapshot (ZFS/TrueNAS) while running is fine too.
- **Update**: `docker compose pull && docker compose up -d`. Configs are regenerated from `.env` at every start; your data is untouched.
- **Logs**: `docker compose logs -f`. All services log to the container output.
- **Restore**: put the `data` folder back and start the container.

`/data` layout: `mail/<domain>/<user>/Maildir`, `mailflow.db`, `dkim/<domain>.mail.key`, `certs/`, `secrets/`, `postfix/` (queue), `redis/` (spam-filter learning), `generated/` (rebuilt automatically).

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| "Single sign-on is unavailable" | The container must reach `OIDC_ISSUER` (try `docker exec mailflow curl -s $OIDC_ISSUER/.well-known/openid-configuration`). Check the redirect URI matches exactly. |
| Sign-in works but "not in the group that is allowed" | Add `groups` to the client's scopes and make sure the claim is sent. |
| Certificate stays self-signed | Admin → Overview shows the Let's Encrypt error. Usually the `A` record doesn't point at you yet or port 80 isn't forwarded. Use `ACME_STAGING=true` while experimenting (rate limits). |
| Outgoing mail sits in the queue | Admin → Mail queue shows the reason. "Connection timed out" on port 25 means your ISP blocks it: configure a relay. |
| Mail goes to Gmail/Outlook spam | Admin → Deliverability. Use a relay on residential IPs; check DNS is all green; send to mail-tester.com for a score. |
| Spam filter sees every sender as `172.x.x.x` | Your Docker setup hides client IPs (userland proxy). Use host networking (`network_mode: host`) or disable `userland-proxy` in Docker's `daemon.json`. |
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
| `BEHIND_PROXY` | `false` | Serve webmail as HTTP for your own reverse proxy |
| `ENABLE_IPV6` | `false` | Listen on IPv6 too |

## Development

```bash
cd app && npm install && npm run build
```

The backend is plain Node.js (`app/server`), the UI is React + Vite (`app/web`). Service configs are templates in `rootfs/etc/mailflow`, rendered by `rootfs/usr/local/bin/mailflow-entrypoint` at container start.
