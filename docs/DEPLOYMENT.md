# Installing and running DMS on a server

For the person who sets up and looks after the server (OD-48, OD-49). One Ubuntu 24.04 server holds PostgreSQL 16, the web server, the messaging worker and Caddy for HTTPS. The commands were run on empty Ubuntu 24.04 machines; docs/PHASE6_PLAN.md §19 says which few were not.

**Before you start**

| Needed | Why |
|---|---|
| A server with Ubuntu 24.04, at least 2 processors, 4 GB memory, 40 GB disk | 4 processors and 8 GB for 20 people at once |
| A name such as `dms.yourcompany.com` that points to the server; ports 80 and 443 open | Caddy gets the HTTPS certificate with it. The application does not work without HTTPS |
| A place for backup copies outside this building: cloud storage, or a computer reachable by SFTP | If the server burns or is stolen, its own backups are gone too |
| A safe place **away from the server** for three secrets (§6) | Without them a backup cannot be used |

**Work as root:** type `sudo -i` first, after every sign-in to the server. The program's folder `/opt/dms` is closed to ordinary accounts, so `cd /opt/dms` fails without it ("Permission denied"). The commands still say `sudo -u …` where another account must do the work. Values in capital letters are yours to replace.

---

## 1. Programs

```bash
sudo apt-get update
sudo apt-get install -y postgresql-16 caddy age rclone git curl ca-certificates xz-utils openssl
```

Node.js 22 from its maker, checked before it is used:

```bash
cd /tmp
FILE=$(curl -fsS https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o 'node-v22[0-9.]*-linux-x64.tar.xz')
curl -fsSO "https://nodejs.org/dist/latest-v22.x/$FILE"
curl -fsS https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep " $FILE$" | sha256sum --check
sudo tar -xJf "$FILE" -C /usr/local --strip-components=1 --exclude='*.md' --exclude='*/LICENSE'
node --version
```

`sha256sum` must say `OK`. Node.js does not update itself: repeat this block every few months (§10).

## 2. Accounts and folders

`dmsadmin` owns the program and does the updates. `dms` runs it, and cannot change it or read the owner's database password.

```bash
sudo useradd --system --create-home --home-dir /var/lib/dms --shell /usr/sbin/nologin dms
sudo useradd --system --create-home --home-dir /var/lib/dmsadmin --shell /usr/sbin/nologin --groups dms dmsadmin
sudo chmod 750 /var/lib/dms /var/lib/dmsadmin
sudo install -d -o dms -g dms -m 700 /var/lib/dms/uploads /var/backups/dms
sudo install -d -o dmsadmin -g dms -m 750 /opt/dms
```

## 3. Database

Make two passwords (`openssl rand -hex 24`, twice) and put them in place of `OWNER_PASSWORD` and `APP_PASSWORD`:

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE dms     LOGIN PASSWORD 'OWNER_PASSWORD';
CREATE ROLE dms_app LOGIN PASSWORD 'APP_PASSWORD';
CREATE DATABASE dms OWNER dms ENCODING 'UTF8' TEMPLATE template0;
ALTER SYSTEM SET log_parameter_max_length = 0;
ALTER SYSTEM SET log_parameter_max_length_on_error = 0;
SELECT pg_reload_conf();
SQL
```

PostgreSQL listens only on this machine. Leave it so.

## 4. The program

```bash
sudo -u dmsadmin git clone https://github.com/grapebdg2g-ops/distribution-management-system.git /opt/dms
cd /opt/dms
sudo -u dmsadmin cp .env.example .env
sudo chown dmsadmin:dms .env && sudo chmod 640 .env
echo 'DATABASE_OWNER_URL="postgresql://dms:OWNER_PASSWORD@localhost:5432/dms"' | sudo -u dmsadmin tee .env.owner > /dev/null
sudo chmod 600 .env.owner
```

Edit `/opt/dms/.env` (`sudo nano /opt/dms/.env`):

| Setting | Value |
|---|---|
| `DATABASE_URL` | `postgresql://dms_app:APP_PASSWORD@localhost:5432/dms` |
| `TEST_…` | Delete these three lines |
| `APP_URL` | `https://dms.yourcompany.com`, exactly as people type it |
| `DMS_DB_WRITE_KEY` | A new value from `openssl rand -hex 32` |
| `SEED_ADMIN_USERNAME`, `SEED_ADMIN_FULLNAME`, `SEED_ADMIN_PASSWORD` | The first administrator. The password must be changed at the first sign-in |
| `SEED_COMPANY_NAME`, `SEED_FY_START` | Your company; the first day of the financial year in which you start |
| `UPLOAD_DIR` | `/var/lib/dms/uploads` |
| `BACKUP_DIR` | `/var/backups/dms` |
| `BACKUP_RECIPIENT`, `BACKUP_COPY_TO` | See §6 |

Then:

```bash
cd /opt/dms
sudo -u dmsadmin npm ci
sudo -u dmsadmin npm run db:generate
sudo -u dmsadmin npm run db:migrate
sudo -u dmsadmin npm run db:seed
sudo -u dmsadmin npm run build
sudo -u dms npm run db:verify
```

The last line must say that all checks passed.

## 5. Services and HTTPS

```bash
cd /opt/dms
sudo cp deploy/dms-web.service deploy/dms-worker.service deploy/dms-backup.service deploy/dms-backup.timer /etc/systemd/system/
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo sed -i 's/dms.example.com/dms.yourcompany.com/' /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now dms-web dms-worker dms-backup.timer
sudo systemctl reload-or-restart caddy
curl -fsS http://127.0.0.1:3000/api/v1/health
```

The answer must be `{"status":"ok"}`. Now open `https://dms.yourcompany.com` in a browser and sign in.

- The services start with the server and start again by themselves after a failure.
- **Office network without an internet name:** put `tls internal` in the Caddyfile block. Every computer must then be told to trust Caddy's own certificate (`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`).
- **Firewall:** `sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable`. Nothing else needs to be reachable.
- **What is it doing?** `systemctl status dms-web`, and `journalctl -u dms-web -u dms-worker -u dms-backup --since today`.

## 6. Backup: key and place

**The key.** Make it on **your own computer**, not on the server (`age` exists for Windows, macOS and Linux):

```bash
age-keygen -o dms-backup.key
```

It shows a public key, `age1…`. Put that one into `BACKUP_RECIPIENT`. The server can then write backups, but nobody can read them with what is on the server.

**Keep these three away from the server**, in two places, for example a password manager and a printed sheet in a safe:

| Secret | Without it |
|---|---|
| The file `dms-backup.key` | **No encrypted backup can ever be opened. Nobody can help, neither we nor the maker of `age`** |
| `DMS_DB_WRITE_KEY` from `.env` | A restored database refuses the application's entries until a new key is set (§8) |
| A copy of the whole `.env` | You must fill it in again |

**The place.** `rclone` knows about 70 kinds of storage. Its settings belong to the account that makes the backup:

```bash
sudo -u dms rclone config
sudo -u dms rclone lsd NAME:
```

Put the destination into `BACKUP_COPY_TO`, for example `NAME:dms-backups`. Only a name made with `rclone config`, or a folder: settings written into the line itself (`:sftp,pass=…:`) are refused, because the password would reach the log. For a disk mounted on the server use a folder on it, and tell the service with `sudo systemctl edit dms-backup`; `AssertPathIsMountPoint` makes the backup fail loudly when the disk is not there, instead of writing beside it:

```ini
[Unit]
RequiresMountsFor=/mnt/backup-disk
AssertPathIsMountPoint=/mnt/backup-disk
[Service]
ReadWritePaths=/mnt/backup-disk
```

A disk in the same building does not help against fire or theft.

**Google Drive.** Use a Google account made only for this. `rclone` needs a "client ID" of your own; its shared one is being switched off in 2026.

1. On your computer, at `https://console.cloud.google.com`: make a project, enable the **Google Drive API**, and set up the consent screen with the audience *External*. Under *Data Access* add the scope `https://www.googleapis.com/auth/drive.file`.
2. Under *Audience* choose **Publish app**. While it says "Testing", Google ends the access after 7 days and the copies stop. If the button is grey, Google first wants a home page and a privacy page under *Branding*.
3. Make an OAuth client of the type *Desktop app*. Note its ID and secret.
4. Google asks for permission in a browser, and the server has none. So sign in to the server from your computer with a tunnel, then start the setup:

```bash
ssh -L 53682:127.0.0.1:53682 YOU@dms.yourcompany.com
```

```bash
sudo -u dms rclone config
```

| Question | Answer |
|---|---|
| New remote; name | `n`; `gdrive` |
| Storage | `drive` |
| `client_id`, `client_secret` | From point 3 |
| `scope` | `3` (`drive.file`: only files made by this server) |
| `service_account_file` | Press Enter |
| Edit advanced config | `n` |
| Use auto config | `y`. Open the address it shows (`http://127.0.0.1:53682/auth?…`) in the browser of **your computer** and allow the access |
| Shared Drive | `n` |

5. Put `BACKUP_COPY_TO="gdrive:dms-backups"` into `.env`, and look at the space with `sudo -u dms rclone about gdrive:`.

If Google ends the access later, connect again through the same tunnel with `sudo -u dms rclone config reconnect gdrive:`. For a restore you need none of this: download the file from Google Drive with a browser. Deleted copies stay in Google's bin for 30 days, but somebody who has taken over the server can empty the bin too; download one backup a month to a disk that is kept elsewhere.

If the storage can keep deleted files for some time ("versioning"), turn that on: then even someone who takes over the server cannot destroy the copies.

**Try it now:**

```bash
sudo systemctl start dms-backup
journalctl -u dms-backup -n 20 --no-pager
```

It must say `encrypted`, `Copied to … and compared`.

## 7. Backup: every day

- Every night at 02:30 the server saves the database and all files, encrypts them, and sends them to the other place. It keeps 14 here and 12 months there. At worst, one day of work is lost.
- **Look at Settings → Backup once a week.** It warns when the last backup is older than 26 hours, when a copy did not arrive, or when a file is missing. Nobody gets a message by themselves.
- A night without internet is made up for in the next one.
- Before every update: `sudo systemctl start dms-backup`.

## 8. Restore

**This replaces all data.** What was entered after the backup is lost. If the server still works, make a backup of the present state first.

**On the same server**

```bash
cd /opt/dms
sudo systemctl stop dms-web dms-worker
sudo scripts/restore.sh /var/backups/dms/dms-YYYYMMDD-HHMMSS.tar.age --key /path/to/dms-backup.key
sudo systemctl start dms-web dms-worker
```

Bring the key on a USB stick and take it away again. The script asks for the name of the database (`dms`), checks the archive before it changes anything, restores, runs all ledger checks, and compares the key figures with those saved in the backup. The last lines must say `All … checks passed` and `All … key figures are the same`.

**On a new server**

1. Do §1 to §3. In §4, stop after `npm run db:generate`; use your saved `.env`, with the new database passwords.
2. Fetch a backup: set up the place as in §6, then `sudo -u dms rclone copy NAME:dms-backups/dms-YYYYMMDD-HHMMSS.tar.age /var/backups/dms/`. Or download it with a browser and copy it to the server.
3. `sudo scripts/restore.sh …` as above.
4. `sudo -u dmsadmin npm run build`, then §5.

**The write key is lost?** Put a new one into `.env` (`openssl rand -hex 32`). Then tell the database to forget the old one and register the new one:

```bash
sudo -u postgres psql -d dms -c "CREATE OR REPLACE FUNCTION dms_app_key_hash() RETURNS TEXT AS \$\$ SELECT NULL::text \$\$ LANGUAGE sql STABLE SET search_path = public, pg_temp"
sudo -u dmsadmin npm run db:register-write-key
```

## 9. Rehearse it: every three months

A backup that was never restored is only a hope. The rehearsal runs next to the working application and does not touch it:

```bash
cd /opt/dms
sudo -u dms rclone copy NAME:dms-backups/dms-YYYYMMDD-HHMMSS.tar.age /var/lib/dms/drill/
sudo scripts/restore-drill.sh /var/lib/dms/drill/dms-YYYYMMDD-HHMMSS.tar.age --key /path/to/dms-backup.key
sudo rm -r /var/lib/dms/drill
```

Take the copy from the **other place**, and the key from **where you keep it**: that is what is being tested. Write down the date, the time it took and the figures it shows. Once a year do it on another computer, by "On a new server".

## 10. Updates

**The application**

```bash
cd /opt/dms
sudo systemctl start dms-backup
sudo -u dmsadmin git rev-parse HEAD
sudo systemctl stop dms-web dms-worker
sudo -u dmsadmin git pull --ff-only
sudo -u dmsadmin npm ci
sudo -u dmsadmin npm run db:generate
sudo -u dmsadmin npm run db:migrate
sudo -u dmsadmin npm run db:seed
sudo -u dmsadmin npm run build
sudo -u dms npm run db:verify
sudo cp deploy/dms-*.service deploy/dms-*.timer /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl start dms-web dms-worker
```

Read the notes for the version in the README first (*Updating an existing installation*). Note the line that `git rev-parse` shows: it is the version you come from.

**The way back**, if something in it fails: `sudo -u dmsadmin git checkout THAT_VERSION`, `sudo -u dmsadmin npm ci`, `sudo -u dmsadmin npm run db:generate`, restore the backup made a moment ago (§8), `sudo -u dmsadmin npm run build`, start the services. A migration that stopped has changed nothing of its own, but earlier ones of the same update may have been applied; the restore puts all of it back.

**From the version before Phase 6** (`main` at `fad05b8`): the database needs its second role, and the backup of that version holds no uploaded files, so copy the upload folder too. Follow README, *From Phase 5 to Phase 6*, then §5 and §6 here. For the way back to that version, first put the owner's connection into `DATABASE_URL` again: it knows only one role, and its `restore.sh` stops with "must be owner of schema public" otherwise.

**The system:** `sudo apt-get update && sudo apt-get upgrade` once a month, Node.js by §1, then `sudo systemctl restart dms-web dms-worker`. Ubuntu installs its security updates by itself. Stay on PostgreSQL 16 unless you plan a move.

## 11. Before the first real entry

Do it in this order, and sign each line.

| # | Check |
|---|---|
| 1 | `db:verify`: all checks passed. The two warnings about `log_parameter_max_length` do not appear |
| 2 | Sign-in works over `https://`; `http://` leads there |
| 3 | First password changed. The seed password in `.env` is removed (`SEED_ADMIN_PASSWORD=""`) |
| 4 | Settings: company, logo, financial year, numbering, business rules, approval limit |
| 5 | A user for every person with the right role; nobody shares a login. At least **two** people who may approve |
| 6 | The three secrets of §6 are in two places away from the server |
| 7 | A backup ran by itself at night, its copy arrived, and Settings → Backup shows no warning |
| 8 | §9 was done once, with the key from its safe place |
| 9 | Data loaded in the order of README, *Loading your existing data*, up to the last day of the old books |
| 10 | Compared with the old books on that day: stock quantity and value, what each customer owes, what each supplier is owed, every cash and bank account, trial balance. **Every difference explained and signed by the accountant** |
| 11 | One invoice, one collection, one purchase entered, printed and reversed, together with the people who will do it |
| 12 | A backup is made and kept separately: "opening state" |
| 13 | After some weeks without trouble: `HSTS_MAX_AGE="31536000"` in `.env`, restart `dms-web` |

**The way back.** Keep the old books or the old program running beside this one for the first month. Until line 12 you can start again at any time: restore, or make the database new. After it, a mistake is corrected by a reversal, never by a restore, because a restore removes everybody's work since the backup.
