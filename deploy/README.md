# Deploying Rimaye

The server runs on an Oracle Linux 9 arm64 VM behind an HTTPS front proxy, with Postgres 17 on the same
machine. It needs about 550 MB of database and 50 MB of RAM, and its hourly sync asks Camptocamp at most 2.5
times a second for up to an hour.

## Before a public launch

- **Satellite outside France, Switzerland and Austria**: Esri's, through an ArcGIS Location Platform key, free up
  to 2 million tiles a month. The deploy's build reads it from Whisper as `ARCGIS_KEY`; a local build from
  `ARCGIS_KEY=...` in a `.env` at the top of the repository. Keep pay-as-you-go off and the key limited to the
  site's addresses at location.arcgis.com; a new key is `whisper-secrets rotate ARCGIS_KEY`.
- **Camptocamp**: Rimaye mirrors their routes and outings and asks their API live when someone opens an
  itinerary. Agree on that with them, and on drawing an outing's GPS track (CC BY-NC-ND) on a route that has none.
- **No money**: winds.mobi, Open-Meteo and Camptocamp's outings forbid commercial use: no ads, in-app purchase or
  paid tier while they are used. BRouter, Nominatim and OpenTopoMap are community servers: fine for a beta, to
  host or pay for once traffic grows.
- **Between Cloudflare and the VM**: a Cloudflare origin certificate on nginx, SSL set to Full (strict), and a firewall
  that lets in Cloudflare's addresses only (cloudflare.com/ips). The limit per visitor (`server/src/visitors.rs`)
  counts on it.
- **Backups**: `versant-backup.timer` keeps 14 nightly copies of what people wrote in `/var/lib/versant-backup`, on the
  VM's own disk. Copy them off it, or turn on Oracle's boot volume backups.
- SCAN 25 (IGN's 1:25,000 map) is not open data: it needs an IGN key and is free only up to a usage threshold.

## Install

```bash
# 1. Postgres: a database and a role for Rimaye (pg_trgm and unaccent come with contrib)
sudo dnf install -y postgresql17-contrib
sudo -u postgres createuser versant
sudo -u postgres createdb -O versant versant
sudo -u postgres psql -d versant -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS unaccent;'

# 2. User, files, config
sudo useradd --system --home /opt/versant --shell /sbin/nologin versant
sudo mkdir -p /opt/versant/web
sudo tee /opt/versant/.env >/dev/null <<'ENV'
DATABASE_URL=postgres:///versant?host=/run/postgresql&user=versant
VERSANT_ADDR=127.0.0.1:8787
RUST_LOG=info
# SKITOUR_KEY=        a skitour.fr API key, for the Skitour sync
# ANTHROPIC_API_KEY=  a platform.claude.com key: the confidence reading, the sentence search and the assistant
# WINDY_WEBCAMS_KEY=  an api.windy.com/keys key (free plan): Windy's webcams in the Photos tool
# The roadmap's owner sign-in (/?roadmap=owner); make one with: openssl rand -hex 32
# VERSANT_OWNER_TOKEN=
ENV
sudo chown root:versant /opt/versant/.env && sudo chmod 640 /opt/versant/.env   # the Skitour key: not for every user
```

From your Mac, build for the VM (Oracle Linux 9 arm64, glibc 2.34) and copy the files:

```bash
./deploy/build-linux.sh                                  # builds in an oraclelinux:9 container
scp deploy/dist/versant deploy/*.service deploy/*.timer opc@<vm>:/tmp/
npm install && npm run build                             # the web app, bundled, in deploy/dist/web
scp -r deploy/dist/web opc@<vm>:/tmp/versant-web
```

Back on the VM:

```bash
sudo install -m 755 /tmp/versant /opt/versant/versant
sudo cp -r /tmp/versant-web/. /opt/versant/web/         # adds to it: a page opened before the deploy still finds its old script
sudo semanage fcontext -a -t bin_t '/opt/versant/versant'   # SELinux: the binary is bin_t, and stays so after a relabel
sudo restorecon -Rv /opt/versant
sudo cp /tmp/versant.service /tmp/versant-{sync,backup}.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now versant versant-sync.timer versant-backup.timer
curl -fsS http://127.0.0.1:8787/api/health
```

The server calls out over HTTPS, so the VM must be allowed to reach: `api.camptocamp.org` and `skitour.fr`
(sync and itinerary pages), `static.avalanche.report` (avalanche bulletins, kept 30 minutes) and `brouter.de`
(the hiking profile with a difficulty limit).

## Updates from GitHub

Once the repository is on GitHub, `.github/workflows/` does the rest. Secrets go in the repository's
Settings, Secrets and variables, Actions (or `gh secret set NAME`):

| Workflow | Runs | Does | Secrets |
|---|---|---|---|
| `ci.yml` | every push and pull request outside `ios/` | web: types, tests, bundle. Server: tests, then every migration on an empty Postgres 17 and a request | none |
| `ios.yml` | pushes and pull requests that touch `ios/` | VersantKit tests, simulator build, French strings | none |
| `deploy.yml` | by hand | tests, builds for the VM, installs the binary, web app and systemd units, restarts, checks `/api/health` | `WHISPER_PASSPHRASE` (the rest is in Whisper, below) |
| `uptime.yml` | every 15 minutes | asks the site's `/api/health` from outside; GitHub emails when it fails | none |
| `testflight.yml` | pushes to main that touch `ios/`, a tag `ios-v1.0.1`, or by hand | archives, signs with the API key, uploads to App Store Connect | `WHISPER_PASSPHRASE` (the key is in Whisper, below) |

`deploy.yml` replaces the "From your Mac" and "Back on the VM" steps above, the first time too; steps 1
and 2 (database, user, `.env`) are done by hand, once. Start it with `gh workflow run deploy.yml --ref main`.

### The deploy's secrets, in Whisper

The VM's address, the SSH user and its key are kept in [Whisper](https://github.com/quentinved/Whisper), end-to-end
encrypted: `deploy/.env.whisper` names them, and the [Whisper Secrets action](https://github.com/quentinved/Whisper#use-in-github-actions)
loads them for the steps that copy to the VM. GitHub holds only the team passphrase. Set it up once, from `deploy/`
(`whisper-secrets` 1.1 or later):

```bash
whisper-secrets init                       # .whisperrc (gitignored) and an invite link for whoever else deploys
printf 'DEPLOY_HOST=%s\nDEPLOY_USER=opc\nDEPLOY_SSH_KEY_B64=%s\n' '<vm address>' \
  "$(base64 < ~/.ssh/<deploy key> | tr -d '\n')" > .env   # Whisper keeps one-line values: the key goes base64
whisper-secrets import && rm .env
jq -r .passphrase .whisperrc | gh secret set WHISPER_PASSPHRASE
git add .env.whisper                       # names and ids only, never values
```

A new key or address: `whisper-secrets rotate DEPLOY_SSH_KEY_B64` (or `DEPLOY_HOST`), nothing to commit. Whisper runs
on the same VM, so a deploy also needs whisper.quentinvedrenne.com to answer.

`testflight.yml` reads the App Store Connect key from the same project: `ASC_KEY_ID`, `ASC_ISSUER_ID` and
`ASC_KEY_P8_B64` (the `.p8`, base64), the key `ios/.asc.env` points to on the Mac. A new key: `whisper-secrets
rotate ASC_KEY_P8_B64` and `ASC_KEY_ID`.

## Public address

Since 30 Nov 2026 `versant.quentinvedrenne.com` is the VM: a proxied A record `versant`, the VM's address, as
`whisper` has: the web app, its API and the iPhone app's page all come from it. Since
3 Dec 2026 `rimaye.quentinvedrenne.com` serves the same site for the new name, a proxied A record `rimaye` to the
same VM; `versant` stays, since iPhone builds load it and the browser keeps saved lines per address. To set it up
again:

1. Cloudflare DNS: proxied records `versant` and `rimaye` pointing at the VM, and no custom domain of those names on
   Pages. Turn on Always Use HTTPS and HSTS.
2. The VM's front proxy is nginx on port 80, behind Cloudflare, which ends TLS (nothing listens on 443).
   nginx forwards the `X-Forwarded-Proto` Cloudflare sends, not its own `$scheme` (always `http` here), or the
   owner's sign-in cookie is not marked Secure. SELinux must let nginx reach the app. On the VM:

   ```bash
   sudo tee /etc/nginx/conf.d/versant.conf >/dev/null <<'EOF'
   server {
       listen 80;
       listen [::]:80;
       server_name versant.quentinvedrenne.com rimaye.quentinvedrenne.com;
       location / {
           proxy_pass http://127.0.0.1:8787;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
       }
   }
   EOF
   sudo setsebool -P httpd_can_network_connect 1
   sudo nginx -t && sudo systemctl reload nginx     # a bad file stops at -t: Whisper keeps its config
   curl -fsS -H 'Host: versant.quentinvedrenne.com' http://127.0.0.1/api/health
   ```

3. Check: `curl -fsS https://versant.quentinvedrenne.com/api/health`.

## Found on Google

Each route has a page at `/itineraire/<source>-<id>/<name>`, listed in `/sitemap.xml`. Google finds them by itself, sooner
if told, once:

1. [Search Console](https://search.google.com/search-console), Add property, Domain, `quentinvedrenne.com`: it gives a TXT
   record to add in Cloudflare DNS.
2. Sitemaps, add `https://rimaye.quentinvedrenne.com/sitemap.xml`.
3. URL inspection of one route's page, Request indexing, for five or ten of the best known.

Then Pages says how many are kept, and why the others are not; Performance, what people typed. The address is in
`server/src/page.rs` (`SITE`), `web/robots.txt`, `web/index.html` and the about pages: a move to a domain of its own is cheaper
before Google knows this one.

## First import

Either import from scratch on the VM (about an hour for the lists, then the hourly timer fetches lines,
30 minutes per hour, until all ~70,000 are in):

```bash
sudo -u versant bash -c 'set -a; . /opt/versant/.env; /opt/versant/versant sync c2c-list'
sudo -u versant bash -c 'set -a; . /opt/versant/.env; /opt/versant/versant sync c2c-waypoints'   # the mountain index, ~10 min
```

The same timer then learns which routes each tracked outing was on (one more request per track, a few
hours in all) and gives the routes without a line their best outing's track. Nothing to run by hand.

Or copy the database already built on the Mac, which spares Camptocamp a second full crawl:

```bash
pg_dump -Fc -d versant -f deploy/dist/versant.dump      # on the Mac; it holds the feedback table, keep it out of git
scp deploy/dist/versant.dump opc@<vm>:/tmp/
sudo -u versant pg_restore --clean --if-exists --no-owner --no-acl -d versant /tmp/versant.dump   # on the VM; the Mac's role does not exist there
```

## Day to day

```bash
systemctl list-timers versant-sync.timer                 # next run
sudo journalctl -u versant-sync -n 100 --no-pager        # last sync
sudo journalctl -u versant -n 100 --no-pager             # server
sudo ls -l /var/lib/versant-backup                       # the nightly copies; pg_restore -t feedback reads one back
sudo -u versant psql versant -xc 'SELECT * FROM feedback ORDER BY at DESC LIMIT 20'   # what people sent from the Beta badge
```

Feedback is easier to read and sort on the page itself: open `https://versant.quentinvedrenne.com/?roadmap=owner`
and sign in with `VERSANT_OWNER_TOKEN`. The server answers with an HttpOnly cookie that keeps you signed in
for 30 days, out of reach of the page's scripts, and marks it Secure when the proxy sends
`X-Forwarded-Proto: https`; "Owner: sign out" at the bottom clears it.

A plain crontab works too, instead of the timer: `0 * * * * /opt/versant/versant sync cron` as the
`versant` user, with the `.env` variables exported.
