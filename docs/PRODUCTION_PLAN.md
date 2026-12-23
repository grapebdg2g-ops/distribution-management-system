# Going live: plan

> **Status:** plan **approved** 23-12-2026, OD-51 – OD-54 accepted as recommended ("Accept OD, approve plan"). **Nothing is installed.** Stage 0 can begin; it waits for N1 – N6 (§2). Real work with the system starts only with the owner's written "go" (stage 8).

How each thing is done stands in docs/DEPLOYMENT.md (called "Guide" here). This plan says what is decided, who does what, in which order, and when to stop.

---

## 1. Decided

| Question | Decision |
|---|---|
| OD-48 server | One server with Ubuntu 24.04, Caddy for HTTPS |
| OD-49 backups | Every night, encrypted; 14 on the server, 12 months on **Google Drive** |
| Backup keys | The **public** key is in `.env` on the server. The **secret** key `dms-backup.key` is kept **away from the server** (owner, 23-12-2026) |
| Version | `main` from merge commit `8f6b098` (Phase 6) or later, with both CI jobs passed |
| Messages | SMS stay log-only. E-mail stays off until its settings are entered |

## 2. Still needed from the owner

| # | Needed | Why |
|---|---|---|
| N1 | Where the server is: a hosting company or your office. Memory, processors, disk | At least 2 processors, 4 GB, 40 GB; for 20 people at once 4 processors and 8 GB. In an office also: a fixed internet address and a power backup |
| N2 | The internet name, for example `dms.yourcompany.com`, and who can change its settings | HTTPS does not work without it |
| N3 | A Google account used only for this, with 2-step verification | A lost private account must not take the backups with it |
| N4 | The two places for the secret key, and who can reach them | §4 |
| N5 | Who types the commands on the server | OD-54 |
| N6 | List of users with their roles; at least two people who may approve | Nobody can approve their own opening balances |

**Never send a password, a key or the `.env` file in a chat, an e-mail or to GitHub.**

## 3. Owner decisions

**All accepted as recommended, option (a), on 23-12-2026.**

| # | Question | Options | Recommendation |
|---|---|---|---|
| **OD-51** | Space on Google Drive | (a) Keep every night for 12 months, as approved, and buy space when it is needed. (b) Every night for 30 days and one a month for 12 months: needs about a fifth of the space, and a change in the program | **(a)** to begin with; look at the real figures after three months. See §5 |
| **OD-52** | A copy that the server cannot delete | (a) Once a month somebody downloads the newest backup from Google Drive to a USB disk that is kept with a key. (b) Google Drive only | **(a)**. Whoever takes over the server can also delete what is on Google Drive, and empty its bin |
| **OD-53** | First day of real work | (a) The first day of a month, after two weeks of trial with invented data. (b) Another day | **(a)**. The old books are then closed at a month's end, which makes comparing easy |
| **OD-54** | Who works on the server | (a) You or your technician type the commands from the Guide; I explain, check outputs without secrets, and correct the Guide. (b) Somebody else, named by you | **(a)**. I then never hold your passwords |

## 4. The secrets

| Secret | On the server | Away from the server |
|---|---|---|
| Public key `age1…` | `.env` | Not secret |
| **Secret key `dms-backup.key`** | **Never** | Two USB sticks in two buildings, or one stick and a password manager. **Not on the same Google account** |
| The whole `.env` (with `DMS_DB_WRITE_KEY`) and `.env.owner` | Yes | Together with the secret key, again after every change |
| Access of the server to Google Drive | `/var/lib/dms/.config/rclone/rclone.conf` | Not needed: the files can be downloaded with a browser |

Make the key on your own computer, never on the server. If the secret key is lost, make a new pair at once: the old backups can no longer be opened, the new ones can.

## 5. Google Drive

Setup: Guide §6, *Google Drive*.

- The server gets the narrowest right, `drive.file`: it sees only the files it made itself, nothing else in the account.
- Google sees only encrypted files.
- **Space.** Every backup holds the whole database and **all** attached files, so attachments decide the size. Two years of trading without attachments were 13 MB in the test.

| Attachments per working day | 365 copies after the first year (estimate) | 15 GB without payment lasts about |
|---|---|---|
| None | under 5 GB | Longer than a year |
| 1 MB (about 3 photos) | about 60 GB | 6 months |
| 4 MB (about 12 photos) | about 220 GB | 3 months |

The 15 GB are shared with the mail and photos of that account. When the space is used up, the copy fails and Settings → Backup says so; the backup on the server is still made. The 14 backups on the server also grow: with 1 GB of attachments they need 14 GB of disk.

## 6. Order of work

| Stage | What | Who | Done when |
|---|---|---|---|
| **0. Prepare** | N1 – N6; the key pair made on your computer and put in both places; Google account and its access (Guide §6) | Owner | The secret key opens a small test file from **each** of the two places |
| **1. Server** | Updates; sign-in to the server only with an SSH key, not with a password; firewall; name points to the server (Guide §1 – §2, §5) | Server person | Only ports 22, 80 and 443 answer from outside |
| **2. Install** | Guide §3 – §5 | Server person | `db:verify` 62 / 62 without a warning; the site opens over HTTPS with a certificate from the internet |
| **3. Backup** | Guide §6, then wait for one night | Server person | The nightly backup is on Google Drive; no warning on the screen |
| **4. Rehearse the loss** | Guide §9 with the file from Google Drive and the key from its safe place | Server person and owner | All checks passed, all 17 figures the same; time written down |
| **5. Trial, two weeks** | Users, roles, settings; every person does their daily work with **invented** data; print on your own printers; phones | Everybody | A list of what disturbs; nothing on it stops the work |
| **6. Start clean** | A new, empty database (Guide §3 – §4) with the final company and financial year; users and settings again | Server person, owner | 62 / 62; no trial data |
| **7. Load** | README, *Loading your existing data*; other balances (fixed assets, loans, capital) by journal voucher against Opening Balance Equity, approved by a second person | Accountant, second approver | Guide §11, line 10: every difference explained and signed |
| **8. Go** | Guide §11, all lines signed; backup "opening state" kept separately | Owner | **The owner says "go" in writing** |
| **9. First month** | Old books run beside it. Every day: Settings → Backup. Every week: trial balance and cash compared, `db:verify` | Accountant, server person | One month closed without an unexplained difference |

Stages 0 – 4 are about two days of work and one night of waiting for somebody who knows Linux. Stage 7 depends on the state of the old books.

**What was never tried and is tried here for the first time:** a certificate from the internet (stage 2), the firewall (stage 1), Google Drive itself (stage 3), and this server.

## 7. When to stop

| If | Then |
|---|---|
| `db:verify` reports a failed check | Stop. Enter nothing more, change nothing by hand, keep the output |
| The rehearsal in stage 4 fails | No go. Correct, and repeat stages 3 and 4 |
| A difference in stage 7 cannot be explained | No go. Until line 12 of Guide §11 you can start again with an empty database |
| Something serious in the first month | Go on with the old books, which still run beside it. Do not restore a backup without asking: it removes everybody's work since then |

## 8. Risks

| Risk | What is done |
|---|---|
| Secret key lost | Two places, and a yearly test from both |
| Server taken over | SSH key only; monthly USB copy (OD-52). Then: remove the server's access in the Google account, new server, new passwords and write key |
| Google stops the access (password changed, access removed, app left in "Testing") | Settings → Backup warns after one night. `sudo -u dms rclone config reconnect gdrive:` as in Guide §6 |
| Nobody looks at the backup screen | One named person, every Sunday. The program sends no message by itself |
| Internet in the office fails | With a server at a hosting company nobody in the office can work; with a server in the office those inside can, if the name also leads there from inside. Say in N1 which matters more |

## 9. Not part of this

A real SMS provider, sign-in with a second factor, a second server that takes over by itself, and any new function. Each needs its own plan.
