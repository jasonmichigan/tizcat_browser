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
| Cloudflare | tizcat.com on the Free plan; 8 Workers live; Email Routing still receives hamid@ and ramona@ and forwards to Gmail; Turnstile on for the account forms; Zero Trust team `tizcat` on the Free plan (2026-12-05) |
| Resend | tizcat.com **Verified**; sends TizCat's account emails; 4 emails sent so far, all delivered |
| Zoho | A personal Zoho mailbox (an @zohomail.com address) exists and works. tizcat.com is **not connected** to Zoho, by choice for now (2026-11-28): mail stays in Gmail until TizCat grows |
| TizCat accounts | Sign-up works end to end, with email or with Google, Microsoft or GitHub (2026-12-05). hamid@tizcat.com: his TizCat is linked and syncs (a bookmark test passed). ramona@tizcat.com: made and confirmed, no browser yet |

## Cloudflare

| Item | State |
|---|---|
| Zone tizcat.com | Active since 2026-11-18, Free plan, nameservers celeste and sergi.ns.cloudflare.com |
| www, account, api.tizcat.com | Served by the Workers (proxied) |
| Workers | tizcat-web (changed 2026-11-24), tizcat-account and tizcat-sync (2026-11-20), tizcat-api (2026-11-20), tizcat-ads, tizcat-rewards, tizcat-wallet (2026-11-18) |
| Email Routing | On. hamid@tizcat.com to Hamid's Gmail, ramona@tizcat.com to Ramona's Gmail; everything else is refused. Three verified destination addresses |
| MX and SPF at tizcat.com | Cloudflare's (route1, route2, route3.mx.cloudflare.net; `include:_spf.mx.cloudflare.net`) |
| DMARC | `v=DMARC1; p=none; rua=mailto:hamid@tizcat.com` |
| Turnstile | Widget "TizCat accounts" made 2026-11-29 03:56 UTC: Managed, account.tizcat.com only, no pre-clearance. Switched on about 04:20 UTC for sign-up, log-in, forgot password and send the link again; a real browser passed it on all four forms, and requests without it are refused. 2026-11-29: remembered browsers (option 2) skip it when logging in to the same account again; tested in a real browser and by the server test. The sign-up form now shows Cloudflare's widget, which ticked itself in a real browser ("Success!"); bot-style sign-ups straight to the server are refused (0 accounts made) |
| Zero Trust and Access | Team `tizcat` (tizcat.cloudflareaccess.com), Free plan, One-time PIN added (2026-12-05); application "TizCat admin" for admin.tizcat.com with the policy "TizCat staff". Its audience tag was checked against Access's own sign-in address (the right tag is accepted for admin.tizcat.com, a made-up one is refused). The admin page is live at admin.tizcat.com since 2026-12-05 (Worker tizcat-admin): without a staff sign-in, every address there sends the visitor to Access's sign-in page (checked from outside, a made-up token too); a real staff sign-in (hamid@tizcat.com, code by email) opened it the same day |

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
| Plan or subscription | None bought. Decided 2026-11-28: tizcat.com mail stays in the founders' Gmail for now; Zoho comes when TizCat grows (Forever Free where offered, a small box below the paid plans on zoho.com/mail/zohomail-pricing.html; otherwise Mail Lite 5 GB) |
| Zoho CRM edition and users |  |
| tizcat.com added in the Admin Console | No |
| Mailboxes made | None. hamid@ and ramona@ forward to the founders' Gmail accounts; sending as tizcat.com is the Gmail website through Resend (`visuals\emails_1.docx`, Part 2B) |

## Sending as tizcat.com, for now (decided 2026-11-28)

| Item | State |
|---|---|
| Receiving | Cloudflare Email Routing: hamid@ and ramona@ accepted, unknown addresses refused (checked 2026-11-28 without sending) |
| Sending | Gmail website, "Send mail as" through smtp.resend.com (port 465, SSL, user name resend), one key per founder. Both confirmed by Google 2026-11-29 (00:33 and 00:39 UTC) and both first tests delivered (00:35 and 00:40 UTC). A stopgap: Google removes "Send as" for outside addresses in January 2027, then Zoho (Parts 3 to 6) or a mail program |
| Keys | One Resend key each, sending only, tizcat.com only (`hamid-mail-thunderbird`, `ramona-mail-thunderbird`, made 2026-11-28); both logged in to smtp.resend.com successfully; kept in `%LOCALAPPDATA%\TizCatServer\mail-keys.txt` until saved |
| How long it lasts | Google ends "Send mail as" for outside addresses in January 2027 (support.google.com/mail/answer/17101213); Zoho (Appendix A of the guide) before then |
| Limit | The founders' emails share Resend's free 100 a day and 3,000 a month with TizCat's account emails |

## TizCat accounts

| Item | State |
|---|---|
| Account with hamid@tizcat.com | Made 2026-11-29 03:21 UTC (22:21 on November 28, Boston time), confirmed 03:22, current password format |
| TizCat browser linked to it | "TizCat on Windows", linked 03:24 UTC. First sync 03:24: bookmarks, settings, TizCat (Rewards and New Tab choices) and JibWallet, each stored encrypted (checked 03:26). It syncs every 15 minutes, and half a minute after a bookmark or a synced setting changes |
| Live sync test | A bookmark added at 03:32 UTC reached the server 03:32:47 (bookmarks version +1, a little larger); checked 03:35 |
| Account with ramona@tizcat.com | Made 2026-11-29 03:33 UTC, confirmed 03:34 (the email reached her Gmail through the forward in seconds); no browser linked yet: that happens in a TizCat on her own computer |
| Account with the Zoho address | Made 2026-11-28 15:25 UTC. Deleted 2026-11-29 about 03:50 UTC at Hamid's request, the same way the site's Delete my account does it (its Rewards and synced data first, then its log-ins and the account); it had one website log-in and nothing else |
| Older Yahoo account (2026-11-20) | Old password format, never confirmed; signing up again with that address replaces it |
| Keys form (`%LOCALAPPDATA%\TizCatServer\new-keys.txt`) | Turnstile's two keys handed over 2026-11-28 and moved (the secret to the account server and `secrets.json`, the site key to `config.json`); on 2026-12-05 they were put back in the form at the owner's request, where keys now stay. Access's team name and audience tag handed over 2026-12-05 and moved to `secrets.json` (ACCESS_TEAM_DOMAIN, ACCESS_AUD); they also stay in the form. No Google, Microsoft, GitHub, LinkedIn or Facebook keys yet |

## The guide, part by part

| Part of `emails_1.docx` | State |
|---|---|
| 1. Resend DNS records | Done 2026-11-25 |
| 2. Account emails switch to Resend | Done 2026-11-25 |
| 2B. tizcat.com addresses in Gmail (added 2026-11-28) | Done 2026-11-28: Gmail website "Send mail as" through Resend for both founders; tests out and replies back both delivered (replies 01:01 UTC 2026-11-29). Parts 3 to 6 below are now Appendix A of the guide (version 4) |
| 3. Zoho mailboxes (ownership, mailboxes, DKIM) | Later, when TizCat grows (decided 2026-11-28). A personal Zoho mailbox exists |
| 4. Incoming mail moves to Zoho | Later, with Zoho. Email Routing stays on until then |
| 5. Ramona's first login | Later, with Zoho |
| 6. Two-step sign-in | Later, with Zoho; Part 2B.6 covers the Gmail accounts now |
| 7. Accounts plan and choices | Done 2026-11-28: every recommendation kept (`ACCOUNTS_PLAN.md` section 10); the payment provider waits for prices |
| 8. Connect your TizCat | Done 2026-11-28: account hamid@tizcat.com, sync on, first upload stored. 8.3 (a second TizCat) when there is one |
| 9. Turnstile | Done 2026-11-28: widget made, keys handed over, the check on and tested |
| 10. Cloudflare Access for the admin page | Done 2026-12-05: team, One-time PIN, the TizCat admin lock and its policy made; both values handed over. The admin page was built for you the same day |
| 11. Google, Microsoft, GitHub sign-in | Done 2026-12-05: all three apps made and their keys handed over, each tested against the company itself (ID, secret and return address); the buttons are live on account.tizcat.com the same day. Microsoft first needed the free Azure sign-up, which made TizCat's own directory. The Microsoft secret expires on 2028-12-04 |
| 12. LinkedIn, Facebook | Done 2026-12-05: both apps made and their keys handed over; the buttons are live the same day. Facebook's secret checked with Facebook itself (the app is "TizCat", category Utilities). LinkedIn's app ID is right, but LinkedIn does not have the return address yet (Auth tab, Authorized redirect URLs). The data-deletion page Facebook asks for is live (https://www.tizcat.com/data-deletion). Facebook signs in only the app's own people until the app is Live |

## Next, in order

1. Try each sign-in button once on account.tizcat.com (the last step of Part 11).
2. LinkedIn: in the TizCat app's Auth tab, add the return address
   https://account.tizcat.com/oauth/linkedin/callback (LinkedIn refuses it today), then try the button.
3. Part 13 waits for your go-ahead.
4. Later, when TizCat grows: Zoho (Parts 3 to 6). Email Routing is then
   turned off, Zoho's three MX records and the SPF record
   `v=spf1 include:zohomail.com ~all` go in at tizcat.com; Resend keeps
   working, since its own SPF sits on `send.tizcat.com`.
