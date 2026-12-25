# Panel: Plan after v1 (v1.x and v2)

This plan picks up where [PLAN.md](PLAN.md) ends (Phase 7). Nothing here is
built yet. It follows the same rules as v1: the panel's own install never
touches what already exists, every setup action is previewed and undoable,
the panel only edits files it created, every vendor sits behind an
interface, and every screen ships its how-to guide.

Positioning stays the same: Panel is for people running apps on their own
servers, not a shared-hosting reseller product. What changes is that email
and DNS are now in scope, built in stages so the risky parts come last and
stay opt-in.

---

## 0. Order at a glance

| Release | Theme | Main items |
|---|---|---|
| **v1.1** | Don't lose data | Backups and restore, outgoing mail (relay), notices that nothing is backed up yet until it is |
| **v1.2** | Domains | DNS through provider APIs, automatic records for Sites, wildcard certificates, email at your domain through an external provider |
| **v1.3** | More kinds of sites | PHP-FPM, WordPress, static site builds, cron and scheduled jobs page |
| **v1.4** | Working on apps from the panel | File manager and Git, opt-in web terminal, preview deployments and zero-downtime deploys |
| **v2.0** | More than one server | Agent mode over mTLS, central dashboard, teams and roles, moving a site or app between servers |
| **v2.x** | Running your own services | Full mailbox hosting (dedicated server only), DNS hosted on your servers, object storage, community recipes, more distributions |

Backups come first because everything after it (WordPress, mail, databases
edited from the panel) holds data people can't get back.

---

## 1. Backups and restore (v1.1)

Today PLAN.md says users must be told nothing is backed up. That is the
biggest gap against CloudPanel, Coolify and every hosting panel.

- **What is backed up:** databases the panel knows about (PostgreSQL with
  `pg_dump`, MariaDB with `mariadb-dump --single-transaction`, Redis RDB,
  MongoDB with `mongodump` from Phase 7), app folders and site web roots,
  `.env` files, and the panel's own database and config.
- **Where to:** S3-compatible storage (AWS, Backblaze B2, Cloudflare R2,
  Wasabi, MinIO), another server over SFTP, or a local folder. Each target
  is a driver behind one `BackupTarget` interface.
- **How:** restic, shipped as a single binary in the release like the
  helper (no compile on the server). It gives encryption, deduplication and
  retention (`keep daily 7, weekly 4, monthly 6`) without us writing any of
  it. The repository password is shown once and stored like database
  passwords (encrypted, key outside the database).
- **Schedules** per item, with a "back up now" button before risky actions
  (app redeploys, database edits, WordPress updates).
- **Restore** is previewed like a recipe: what will be overwritten, into a
  new folder or database by default, in place only after re-auth and typed
  confirmation.
- **Proof it works:** a scheduled test restore into a scratch folder or
  database, with the result on the dashboard. A backup that has never been
  restored is a hope, not a backup.
- **Alerts** when a backup fails or hasn't run (uses Phase 6 alerts).

---

## 2. DNS management (v1.2, then v2.x)

### 2.1 DNS at the user's provider, through its API (v1.2)

The user connects their DNS provider once, and Panel edits records there.
Nothing runs on the server and no ports open, so the risk is low.

- **Providers:** Cloudflare first, then DigitalOcean, Hetzner, Route 53,
  Porkbun, Namecheap, Gandi, deSEC. Each is a driver behind a
  `DnsProvider` interface (list zones, list/create/update/delete records),
  so adding one is adding one class.
- **Tokens** are scoped as narrowly as the provider allows (one zone,
  DNS-edit only), stored encrypted, never sent back to the browser. The
  guide shows exactly which permissions to tick.
- **A zone editor** for A, AAAA, CNAME, MX, TXT, CAA, SRV records, with a
  preview of each change and a warning before changing records that point
  away from this server (someone else's mail or site may depend on them).
- **Panel only removes records it created**, the same rule as config files.
  Records it didn't create can be edited, never bulk-deleted.
- **Sites get their records automatically.** Creating a site offers to set
  the A/AAAA records (and `www`), waits for them to propagate, then issues
  the certificate. Today the panel can only tell the user what to set.
- **Wildcard certificates** (`*.example.com`) through Let's Encrypt's DNS
  check (certbot DNS plugins or lego), which the current webroot method
  can't do. Needed for preview deployments per branch (section 5).
- **Email records in one click** for section 3: MX, SPF, DKIM, DMARC.
- **Drift check:** a site whose record no longer points here is flagged.

### 2.2 DNS hosted on your own servers (v2.x)

PowerDNS (authoritative, with its API) as an opt-in recipe. It needs two
nameservers on different machines plus glue records at the registrar, and
if the server goes down the domains stop resolving too. That makes it a
poor fit for one server, so it waits for multi-server mode (section 6),
where the panel can run the primary on one server and a secondary on
another. Refused with a reason when there is only one server.

---

## 3. Email (in stages: v1.1, v1.2, v2.x)

Installing a mail server is easy; getting its mail delivered is not, and
most of that is outside our control:

- Outgoing port 25 is blocked by default on many VPS providers (AWS, GCP,
  DigitalOcean, often Hetzner for new accounts, Vultr until requested).
- New VPS IP addresses are often on blocklists, and Gmail and Outlook send
  mail from new servers to spam.
- A reverse DNS (PTR) record is required, and only the VPS provider can set
  it.
- Spam and virus filtering (Rspamd, ClamAV) can need 1–2 GB of memory.
- Many servers already run Postfix or Exim for local mail, and the panel
  never edits config it didn't create.
- A mail server is exposed to constant attack, and mailboxes need backups.

So email ships in three stages, each useful on its own.

### 3.1 Stage 1: sending only (v1.1)

- A send-only Postfix (listening on 127.0.0.1 only) that relays through a
  sending service: Amazon SES, Postmark, Resend, Brevo, Mailgun, or any
  SMTP host. Each service is a preset behind one form.
- Refused, with the reason, when another mail server already owns port 25;
  the guide shows how to point that one at a relay instead.
- SPF, DKIM and DMARC records listed for the user to set, or set
  automatically once DNS (section 2.1) is connected.
- A "send a test email" button and a check of the result headers.
- Apps on the server and the panel's own alerts (Phase 6) use it.

### 3.2 Stage 2: email at your domain through a mailbox provider (v1.2)

Most people want `me@example.com`, not their own mail server. A wizard
for Zoho Mail, Google Workspace, Microsoft 365, Migadu, Fastmail and
Proton sets the MX, SPF, DKIM, DMARC and verification records through the
DNS integration, then checks them. Nothing is installed on the server.

Also here: **forwarding only** (`hello@example.com` → a Gmail address)
through providers that offer it (Cloudflare Email Routing, ImprovMX,
Forward Email), again with DNS set automatically.

### 3.3 Stage 3: full mailbox hosting (v2.x, dedicated server only)

- An opt-in recipe, offered only on a server where no other mail server is
  installed. The guide recommends a separate server for mail.
- **Stalwart** as the first choice: one program that does SMTP, IMAP, JMAP,
  spam filtering and DKIM signing, much lighter than Postfix + Dovecot +
  Rspamd and easier to undo cleanly. Re-check its licence and packaging
  before building.
- **Pre-checks, all must pass before installing:** outgoing port 25 open
  (tested against a known host), PTR record matches the mail hostname, the
  IP is on no major blocklist, ports 25/465/587/993 are free, enough memory.
  Each failure says exactly what to ask the VPS provider for.
- Domains, mailboxes, aliases, quotas and catch-all from the panel; DNS
  records set automatically; MTA-STS and TLS-RPT included.
- Webmail (SnappyMail or Roundcube) as a separate add-on recipe, served as
  a Site.
- Mailboxes are included in backups (section 1) automatically.
- Ongoing checks on the dashboard: blocklist status, DMARC reports, queue
  size, certificate expiry.

Reseller accounts and billing stay out of scope.

---

## 4. More kinds of sites (v1.3)

- **PHP-FPM** recipe (distribution packages, several versions side by side
  where the distribution or a trusted repository offers them), with a Site
  type "PHP app" and per-site pools running as the site's own user.
- **WordPress:** creates the database and user, downloads and verifies
  WordPress, sets file ownership and `wp-config.php` with fresh salts,
  installs WP-CLI. Updates from the panel take a backup first. Hardening
  defaults: `xmlrpc.php` blocked, `wp-config.php` not served, PHP not run
  from uploads.
- **Static sites built from Git** (Vite, Astro, Hugo, Next export): build
  on the server, serve the output folder, keep the previous build for
  instant rollback.
- **Cron and scheduled jobs page:** a managed crontab per user (only lines
  the panel added are editable; others are shown read-only), or systemd
  timers. Shows last run, exit code and output.
- **Redirects and simple site rules** (redirect a domain, maintenance page,
  basic auth) as site options.

---

## 5. Working on apps from the panel (v1.4)

These are in the existing post-v1 backlog; this section orders them.

- **File manager** limited to chosen roots, running as the logged-in user,
  never root. Upload, download, edit, permissions, zip/unzip.
- **Git** for app folders: see changes, commit, push, pull, switch
  branches. Uncommitted work is never thrown away without a warning. (The
  code editor itself moved forward to v1's Phase 6 in TODO.md.)
- **Opt-in web terminal** through a PTY in the helper as the logged-in
  user, off by default, re-auth to open, every session in the audit log.
- **Preview deployments** per branch or pull request on
  `<branch>.<app>.example.com` (needs wildcard DNS and certificates from
  section 2.1), removed when the branch is deleted.
- **Zero-downtime deploys:** blue/green for PM2 and Compose (start the new
  version on a second port, health check, switch Nginx, stop the old one).
- **Per-app resource use:** CPU and memory per app (systemd or Docker
  cgroups) on the app page, with optional limits.

---

## 6. More than one server (v2.0)

The database already has `server_id` on every table (PLAN.md section 8),
so this was planned from the start.

- **Agent mode:** the helper on other servers talks to one main panel over
  mTLS. Agents connect out to the main panel, so other servers need no open
  port.
- **Central dashboard:** every server's health, alerts, sites and apps in
  one place, with a server switcher.
- **Teams and roles** beyond admin and viewer: per-server and per-app
  access, invites, and the audit log filtered by person.
- **Move a site or app to another server:** copy files and database through
  a backup, set it up on the target, switch DNS (section 2.1), keep the old
  one until the user confirms.
- **Server templates:** export the recipes applied to one server and apply
  them to a fresh one ("make this new VPS like that one"), each step
  previewed as usual.
- **API tokens** for scripts and CI (scoped, expiring, revocable), and
  `panelctl` able to talk to a remote panel.

---

## 7. Other additions worth doing

| Item | Why | When |
|---|---|---|
| Uptime checks from outside the server | A server can't report that it's down. Use a second Panel server (v2.0) or a free external checker the user connects | v1.2 (external), v2.0 (between servers) |
| Public status page per site | Small teams want one without paying for it | v2.x |
| Security updates notice | Show pending security updates and which need a reboot, with "reboot during a quiet hour" | v1.1 |
| Log retention and forwarding | Ship logs to Loki, Better Stack or syslog; cap journald size | v1.3 |
| Object storage recipe (MinIO or Garage) | S3-compatible storage for apps and as a backup target on a second server | v2.x |
| More runtimes | Bun, Deno, Java, Ruby, .NET recipes, detected in Apps | as asked |
| More distributions | RHEL, Alma, Rocky (dnf, firewalld) | v2.x |
| Community recipes | Signed after review, so the catalog grows without root code changes | v2.x |
| Push notifications on phones | The panel as an installable web app with push for alerts | v1.4 |
| Translations | Panel is for people who don't know the commands; not all of them read English | v2.x |

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| A restore overwrites good data | Restore into a new folder or database by default; in place only after re-auth, typed confirmation and a fresh backup of what it replaces |
| A DNS change takes down someone's mail or site | Preview every change, warn on records pointing elsewhere, only delete records the panel created, keep a history to undo |
| Leaked DNS or backup credentials | Narrowest token scope the provider allows, encrypted at rest, never returned to the browser, revocable from the panel |
| Users blame the panel when their mail lands in spam | Stage 3 refuses to install until port 25, PTR and blocklist checks pass, and the guide explains deliverability before anything is installed |
| Mail hosting grows the root helper | Mail runs as its own service and user; the helper only installs and configures it through recipes |
| Scope creep toward a cPanel clone | Each item here is a recipe or a driver behind an interface. Reseller accounts and billing stay out of scope |
