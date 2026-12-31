# Putting Finser App online on DigitalOcean

One server in Bangalore runs everything: the website, the database, the gate scanner,
the secure `https` address, the payment check every 10 minutes and a database copy every
15 minutes. Setup takes about 30 minutes, most of it waiting.

## 1. Create the server (Droplet)

In the DigitalOcean control panel: **Create → Droplets**.

| Setting | Choose |
|---|---|
| Region | **Bangalore (BLR1)** |
| Image | **Ubuntu 26.04 (LTS) x64** |
| Size | Basic → Regular → **2 CPUs, 4 GB memory** ($24 a month) |
| Backups | **Turn on daily backups** (small extra cost shown on the page) |
| Authentication | SSH key if you have one, otherwise a **long password** saved in your password manager |
| Hostname | `finser-app` |

Click **Create Droplet** and copy its **IP address** (for example `139.59.10.20`).

## 2. Point your domain at the server

At the company where you bought the domain, add a DNS record:

| Type | Name | Value |
|---|---|---|
| A | `@` (or a sub-name such as `tickets`) | the Droplet's IP address |

It can take from a few minutes to a few hours to work. You can check from PowerShell:
`nslookup tickets.yourdomain.in` should show the Droplet's IP.

**No domain yet?** Use a free temporary address made from the IP, with dashes instead of
dots: `139-59-10-20.sslip.io`. It gets a proper `https` address too. When the real domain
is ready, run step 4 again with the new name. Links and tickets made on the temporary
address stop working after the switch, so only test with it.

## 3. Open the server's command line

In the Droplet's page: **Access → Launch Droplet Console**. Or from PowerShell on your PC:

```
ssh root@139.59.10.20
```

## 4. Run the setup

Paste these two lines (put in your own domain):

```
curl -fsSL https://raw.githubusercontent.com/jamsheer8040/volley/main/deploy/setup-server.sh -o setup-server.sh
bash setup-server.sh tickets.yourdomain.in
```

It installs everything, makes the database with its own random password, makes the
secret key, builds the app and starts it. It ends with **Done** and your site address.
If it stops with an error, send me the last 20 lines it printed.

## 5. Make your super admin account

```
bash /srv/finser/app/deploy/create-admin.sh
```

Enter your email, press Enter for `SUPER_ADMIN`, then type a password of at least 12
characters twice. The password is not shown while you type.

## 6. Save the secret key somewhere safe

```
grep APP_SECRET /srv/finser/app/.env.local
```

Copy that value into your password manager. Booking links and QR codes are made from it. If the
server is lost and the key with it, printed tickets still scan from a database copy, but links
already sent show QR codes the gate refuses, and tickets cannot be printed again.
Never send it to anyone.

## 7. Set up the event in the admin page

Open `https://tickets.yourdomain.in/admin` and sign in.

1. Create the event: **SASC All India Volley 27**, venue, time zone `Asia/Kolkata`,
   2 Jan 2027 to 8 Jan 2027.
2. Add the 7 match days with gate times, and publish them.
3. Enter seats, printed tickets and prices for each day and category, then the season pass prices.
4. **Payment settings:** WhatsApp ordering, your WhatsApp number, UPI ID and name.
5. **Staff:** create accounts for scanner and ticket issuer phones.

The new server starts empty. Nothing from your PC (test bookings, test events) is copied.
To try things without touching the real event, use **Start test event**, then disable it.

## 8. Check it on phones

- Open the site on a phone and add it to the home screen.
- Sign in on `/scan` with a scanner account and check the camera opens.
- With a test event on, make a WhatsApp order, issue it from the admin page and scan it.

## When Razorpay is approved

1. In Razorpay: **Settings → Webhooks → Add**. URL
   `https://tickets.yourdomain.in/api/payments/razorpay/webhook`, events **payment.captured**,
   **payment.failed** and **order.paid**, and a secret you make up.
2. On the server: `nano /srv/finser/app/.env.local`, fill in `RAZORPAY_KEY_ID`,
   `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`, save (Ctrl+O, Enter, Ctrl+X).
3. `systemctl restart finser`
4. In the admin page, switch **Payment settings** to online payment.
5. Make one small real payment yourself before opening sales.

## Everyday commands

| What | Command |
|---|---|
| Put the latest version online (site offline about 2 minutes; never during gate hours) | `bash /srv/finser/app/deploy/update.sh` |
| Is the site running? | `systemctl status finser` |
| Recent messages and errors | `journalctl -u finser -n 50` |
| List database copies | `ls -lh /var/backups/finser` |
| Copy the latest database copy to your PC (run in PowerShell on the PC) | `scp root@139.59.10.20:/var/backups/finser/<file name> .` |

A super admin can also download a copy without the terminal: **Tournament setup → Backup → Download backup** in `/admin`.
It is the same kind of file as the ones in `/var/backups/finser`. It does not hold `APP_SECRET`, so keep that key safe as well (step 6).

## Restoring a database copy

Only when something has gone badly wrong. It replaces everything with the copy.

```
systemctl stop finser
gunzip -c /var/backups/finser/<file name> | mysql courtside
systemctl start finser
```

To restore a file you downloaded from the admin page, first copy it to the server from PowerShell on the PC with
`scp <file name> root@<server address>:/var/backups/finser/`. On a new server, `APP_SECRET` in `/srv/finser/app/.env.local` must be
the old key before the site starts, or links and new prints will not work (step 6).
