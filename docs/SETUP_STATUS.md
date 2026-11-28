# Outside services: what is set up

Checked on 2026-11-28 (about 16:00 UTC) against the live accounts, not
from memory: Cloudflare through its API (Wrangler's login, read only),
Resend through its API, tizcat.com's public DNS, and TizCat's own account
database (counts and email domains only). No key or password is written
here. The click-by-click guide these steps come from is
`visuals\emails_1.docx`; the plan behind it is `docs\ACCOUNTS_PLAN.md`.

## In one look

| Service | State |
|---|---|
| Cloudflare | tizcat.com on the Free plan; 7 Workers live; Email Routing still receives hamid@ and ramona@ and forwards to Gmail; no Turnstile widget; Zero Trust (Access) not turned on |
| Resend | tizcat.com **Verified**; sends TizCat's account emails; 4 emails sent so far, all delivered |
| Zoho | A personal Zoho mailbox (an @zohomail.com address) exists and works. tizcat.com itself is **not connected** to Zoho yet: no Zoho records in DNS, mail still arrives through Cloudflare |
| TizCat accounts | Sign-up works end to end: an account made with the Zoho address on 2026-11-28 got its email and was confirmed a minute later |

## Cloudflare

| Item | State |
|---|---|
| Zone tizcat.com | Active since 2026-11-18, Free plan, nameservers celeste and sergi.ns.cloudflare.com |
| www, account, api.tizcat.com | Served by the Workers (proxied) |
| Workers | tizcat-web (changed 2026-11-24), tizcat-account and tizcat-sync (2026-11-20), tizcat-api (2026-11-20), tizcat-ads, tizcat-rewards, tizcat-wallet (2026-11-18) |
| Email Routing | On. hamid@tizcat.com to Hamid's Gmail, ramona@tizcat.com to Ramona's Gmail; everything else is refused. Three verified destination addresses |
| MX and SPF at tizcat.com | Cloudflare's (route1, route2, route3.mx.cloudflare.net; `include:_spf.mx.cloudflare.net`) |
| DMARC | `v=DMARC1; p=none; rua=mailto:hamid@tizcat.com` |
| Turnstile | No widget yet (Part 9) |
| Zero Trust and Access | Not turned on; admin.tizcat.com has no DNS record yet (Part 10) |

## Resend

| Item | State |
|---|---|
| Domain tizcat.com | Verified, region North Virginia (us-east-1), added 2026-11-25; sending on, receiving off, open and click tracking off |
| DNS records | All four verified: DKIM `resend._domainkey`, MX and TXT on `send`, CNAME `rsend` (DNS only) |
| API keys | `tizcat-account-worker` (sending only, used by the account server, 2026-11-25) and `tizkat_subs1` (full access, 2026-11-21) |
| Audience | "General", empty; no broadcasts, webhooks or templates |
| Emails sent | 2026-11-25: a sending check (delivered), two test confirmations (Clark and Yahoo, delivered). 2026-11-28 15:25 UTC: "Confirm your TizCat account" to the Zoho address (delivered) |

## Zoho

What can be seen from outside:
- A Zoho mailbox at zohomail.com is in use: it received TizCat's
  confirmation email on 2026-11-28 and the link in it was clicked.
- tizcat.com has no Zoho records: no ownership record, no `zoho._domainkey`
  signature, and its MX and SPF still point to Cloudflare. So the team
  addresses (hamid@, ramona@tizcat.com) are still Cloudflare forwards, not
  Zoho mailboxes.

Not visible from here (add it below when known): the Zoho plan or
subscription chosen, whether Zoho CRM was set up and how, and whether
tizcat.com was added in Zoho's Admin Console without its records yet.

| Zoho detail | Value |
|---|---|
| Plan or subscription | Chosen 2026-11-28: Mail Lite 5 GB, 1 user (about $12 a year). The Forever Free plan did not show in the Admin Console |
| Zoho CRM edition and users |  |
| tizcat.com added in the Admin Console |  |
| Mailboxes made | Planned: one shared mailbox, hamid@tizcat.com, with ramona@ and account@tizcat.com as aliases that both receive and send |

## TizCat accounts

| Item | State |
|---|---|
| Account with the Zoho address | Made 2026-11-28 15:25 UTC, confirmed 15:26, current password format; signed in on account.tizcat.com |
| TizCat browser linked to it | None yet, so sync is not on (Part 8, Step 8.2: log in from TizCat and click **Turn on sync**) |
| Older Yahoo account (2026-11-20) | Old password format, never confirmed; signing up again with that address replaces it |
| Keys form (`%LOCALAPPDATA%\TizCatServer\new-keys.txt`) | All 15 slots empty: no Turnstile, Access, Google, Microsoft, GitHub, LinkedIn or Facebook keys handed over yet |

## The guide, part by part

| Part of `emails_1.docx` | State |
|---|---|
| 1. Resend DNS records | Done 2026-11-25 |
| 2. Account emails switch to Resend | Done 2026-11-25 |
| 3. Zoho mailboxes (ownership, mailboxes, DKIM) | Not done for tizcat.com (no records). A personal Zoho mailbox exists |
| 4. Incoming mail moves to Zoho | Not started: Email Routing still on. Turning it off is done for you, after Part 3, then Zoho's MX and SPF go in |
| 5. Ramona's first login | Waits for Part 3 |
| 6. Two-step sign-in | Not visible from here |
| 7. Accounts plan and choices | Written; open decisions still in `ACCOUNTS_PLAN.md` section 10 |
| 8. Connect your TizCat | 8.1 done (account made and confirmed); 8.2 and 8.3 not yet |
| 9. Turnstile | Not started |
| 10. Cloudflare Access for the admin page | Not started |
| 11. Google, Microsoft, GitHub sign-in | No keys handed over (developer apps may exist but are not visible here) |
| 12. LinkedIn, Facebook | Later, as planned |

## Next, in order

1. Zoho for tizcat.com: Part 3, Steps 3.3 (ownership), 3.4 to 3.6
   (mailboxes) and 3.7 (DKIM).
2. Part 4: Email Routing is turned off for you, then Zoho's three MX records
   and the SPF record `v=spf1 include:zohomail.com ~all` go in at
   tizcat.com. Resend keeps working: its own SPF sits on `send.tizcat.com`.
3. Part 8.2: connect the TizCat browser to the account and turn on sync.
4. Part 9 (Turnstile), then Part 10 (Access), then Part 11 (sign-in apps).
