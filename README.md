# Finser App: Volleyball Ticketing

Backend foundation and public ticket selection preview for the Volleyball Tournament PWA PRD v1.1.

## Putting it online

See [deploy/README.md](deploy/README.md) for the DigitalOcean server setup.

## Local development

Requires Node.js 24 and MySQL 8. Use an existing development database or start the included local MySQL service with `docker compose up -d mysql`.

1. Copy `.env.example` to `.env.local`. Set the database connection and application origin for your local environment. Set `APP_SECRET` to at least 32 random characters. It creates the private booking links, so changing it later breaks links and tickets already sent.
2. Run `npm ci` and `npm run db:migrate`.
3. Use `npm run staff:create -- email@example.com SUPER_ADMIN` to create the super admin, who adds the other admins in `/admin`. Pass a 12–128 character password on stdin from a secure prompt or password manager. Use `SCANNER` for gate staff and `ISSUER` for people who issue tickets.
4. Run `npm run dev` and check `http://localhost:3000/api/health`.

## Foundation API

| Endpoint | Use |
|---|---|
| `GET /api/health` | Verify the application process is running |
| `POST /api/staff/session` | Sign in with `email` and `password` |
| `GET /api/staff/session` | Read the current staff role |
| `DELETE /api/staff/session` | Sign out |
| `GET /api/admin/tournament` | Read the active tournament |
| `POST /api/admin/tournament` | Create it using `name`, `venue`, `timeZone`, `startDate` and `endDate` |
| `POST /api/admin/match-days` | Create a match day using `date`, optional `gateOpen` and `gateClose`, and `publish` |
| `GET /api/admin/match-days` | List match days for the active tournament, including drafts |
| `PATCH /api/admin/match-days` | Publish a match day using `date` and `publish: true` |
| `GET /api/schedule` | List published match days |
| `GET /api/admin/inventory` | Read daily inventory and season prices |
| `PUT /api/admin/inventory` | Set category prices, printed allocations and sales status |
| `GET /api/catalog` | Read public prices and availability for eligible match days |
| `POST /api/checkout/holds` | Create or retry a booking with a temporary reservation in a test environment |

Open `/admin` to sign in as an admin, create the tournament, add or publish
match days, and manage daily and season pass inventory. Set `APP_ORIGIN` to
the same scheme, hostname and port you use to open the panel.

For a daily inventory update, send `type: "daily"`, `date`, `category`, `capacity`,
`printedReserved`, `pricePaise`, and `salesOpen`. For a season update send
`type: "season"`, `category`, `pricePaise`, and `salesOpen`. Use Gallery, Chair
or VIP. Configure capacity for each covered day before opening a season
category. The public page reads MySQL when `DATABASE_URL` is configured.
Without it, the public page opens in sample mode. The catalog subtracts
active holds and paid bookings from online inventory.

The test-only checkout endpoint requires `CHECKOUT_HOLDS_ENABLED=true`. Send
a UUID v4 `id` as the retry key, `type`, `category`, `quantity` (1–99), the
required `guest` details, and `date` for daily reservations. Reuse the same ID for a retry of the same
selection. Expired holds are ignored for capacity and a new attempt needs a
new ID. Leave the endpoint disabled on public deployments until guest
live payments have been tested. With live
inventory, `APP_ORIGIN` and the flag configured, the ticket review lets a guest
enter sample contact details (email is optional), accept the test ticket policy,
and reserve without payment. The API checks the price and covered dates
shown in review against the current catalog before it creates a hold. It
stores the policy version and acceptance time on the same transaction as
the hold. With the flag off, the review remains a preview.

Each reservation creates a booking with a reference such as `SV23456789` and a
private page at `/booking/<token>`. Only the token opens that page. Support
staff can use the reference, which grants no access. Unpaid bookings expire with
their reservation, and paid bookings keep their places.

A customer books at most 10 tickets at a time, online or on WhatsApp; staff sales have no
limit. Indian mobile numbers must have 10 digits starting with 6 to 9, may be typed
with 0, 91 or +91 in front, and are saved as +91 and ten digits. Numbers from other
countries must start with + and the country code.

A payment is always recorded on its own booking's event, so it still lands while a
test event is on the website.

Checkout allows 10 attempts per email or mobile number and 100 per network
address every 15 minutes. The address is the last entry in
`X-Forwarded-For`, so production needs exactly one trusted proxy that sets it.

## Payments

Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` to enable the pay button on
booking pages. For the webhook, add `https://<your domain>/api/payments/razorpay/webhook`
in the Razorpay dashboard with the `payment.captured` and `order.paid` events,
and put its secret in `RAZORPAY_WEBHOOK_SECRET`. Razorpay does not accept
localhost webhooks. Local test payments are confirmed by the booking page instead.

Webhooks and browser messages only prompt a check. The server asks Razorpay for
the order's payments and issues tickets when the captured amount and currency
match. It records these cases in `payments.issue` for the office:
`AMOUNT_MISMATCH`, `SOLD_OUT`, `DATE_PASSED` and `EXTRA_CHARGE`.

Run `npm run payments:reconcile` every few minutes in production. It finds
payments whose webhook never arrived. `APP_SECRET` also creates ticket QR and
manual codes, so changing it breaks every booking link and reprint. Printed QR codes still scan.

## WhatsApp orders and manual tickets

**Payment settings** in `/admin` chooses how new bookings are paid:

- **Online payment** uses Razorpay as described above.
- **WhatsApp orders** saves the order as a draft for staff and gives the customer a button that opens WhatsApp with the order
  details. The customer must press send. The order is in `/admin` either way. The page also shows the UPI ID
  and a UPI payment QR code when an ID is set.

A WhatsApp order holds its places for 2 hours, is limited to 10 tickets, and each mobile number can have one
unpaid order. Changing the setting does not change bookings already made. An expired order can still be issued
while enough places are left.

Drafts come first in the **Bookings** list. Staff confirm the money and issue tickets from the draft, then send them
with **Send tickets on WhatsApp**, which opens a chat with the customer. They use **Issue tickets** for someone who paid the
organizer directly without using the website. The amount must match the price exactly. UPI needs the 12-digit reference (UTR) and a bank
transfer needs its UTR. The database refuses a reference that another live sale already uses, so one payment
covers one booking. Manual sales follow the same prices, capacity and open or closed sales as the website.

An `ISSUER` account sees WhatsApp orders and tickets issued by staff only. It can issue tickets, get their link and
release unpaid orders. Only an admin can cancel issued tickets. Cancelling stops every ticket in the booking, puts
the places back on sale, and is refused once a ticket was used. Money is returned outside the app.

Each payment stores who confirmed it. **Staff accounts** shows totals per person, and the CSV lists who issued each booking.

**Tournament setup → Backup** lets a super admin download the whole database as one `.sql.gz` file. It needs `mysqldump`, which
the server has. Set `MYSQLDUMP` to its full path on a computer where it is not on the `PATH`. Each download is in the audit log.
The file does not hold `APP_SECRET`. `deploy/README.md` has the steps to restore it.

## Testing without Razorpay

Set `TEST_PAYMENTS_ENABLED=true` while `APP_ORIGIN` is on `localhost` to show a
**Simulate payment** button on booking pages. It issues tickets through the same
steps as a real payment, and marks them as test tickets. It stays off on any
other address and with live Razorpay keys.

## Installing as an app

Customers can install the site from `/`, and gate staff can install the scanner from `/scan` as a second app with its own
icon. The two manifests are in `public/`. `public/sw.js` saves only the public files listed in it and shows
`offline.html` when a page cannot load. Change its `version` whenever a listed file changes. It runs in production
builds only, and phones accept it only on a trusted https address, so test it after hosting.

## Test event and real event

One event is on the website at a time. `tournaments.kind` is `REAL`, `TEST` or `ARCHIVED` (kept for reference only).
A super admin starts or disables a test event under **Tournament setup** (`POST /api/admin/events` with `action`
`start_test` or `disable_test`). On a local setup, `npm run test:event on` and `off` do the same.

A test event covers today and tomorrow and copies the real event's prices and payment settings. While it is live,
admins can still prepare the hidden real event. After it is disabled, its bookings stay in the database, its tickets
can no longer be opened, and scanning one shows "Test event disabled". A test event cannot start once the real event
has bookings.

Customers download their PDF from `GET /api/bookings/<token>/tickets`. PDF text
supports Latin letters only. A name in another script is left off the ticket.

## Testing on phones

Keep `npm run dev` running and start `npm run phone` in a second terminal. It prints
an address such as `https://192.168.1.5:3443` and a QR code for phones on the same
Wi-Fi. Accept the certificate warning, because the certificate is made on this
computer. The address changes when the computer's Wi-Fi address changes. Give
another address with `npm run phone -- <address>`.

It passes requests to the app on `localhost`, so simulated payments and the scanner
work as they do on the computer. Links copied from `/admin` still start with
`http://localhost:3000` and do not open on a phone. Use it only on a trusted network.
Windows needs an inbound firewall rule for TCP port 3443, limited to the local subnet.

## Gate scanner

Staff sign in at `/scan` with a `SCANNER` or `ADMIN` account. The camera needs
HTTPS, except on `localhost`. A daily ticket allows one entry in total and a
season pass allows one per match day. The database enforces both.

The server saves an entry before it answers, so a lost connection never shows
an approval. "Try this ticket again" repeats the same request, which returns the
saved approval instead of refusing the ticket. Gate opening and closing times are
shown on tickets but do not block a scan. Staff decide at the gate.

A match day runs from midnight to midnight at the venue, for scanning and for issuing. A ticket or pass issued at 11:59 PM
still works that night, and one issued at 12:01 AM starts with the new day. A scan after midnight uses the entry of the new
day. This replaces the closing-time cutoff in TRN-06 of the PRD.

Each phone chooses which ticket types enter at its gate, and remembers them until staff press **Change**. A valid
ticket of another type shows "Wrong gate" with the gate to send the person to. That scan is not saved as an entry,
so the ticket still works at the right gate. Tick every type on a phone that checks all of them.
An admin can fix the gate on a scanner account under **Staff accounts** instead. The server then uses that gate for every
scan by the account, the phone cannot change it, and a new gate applies from the next scan.

Every ticket has a number on its right edge: a secret code and a 3-digit ending, set under **Tournament setup** > **Ticket
numbers**. Sales stop with a message when the last number is given, until an admin raises it (up to 999). A new code is
used from the next ticket, so earlier tickets keep the number they were given. Test events count up from 1351, 3231, 5471 or 6121 in turn. If the internet or server is down, staff check that number on paper: **Gate list** in the admin prints one
list per category for a match day, with the name and the last four mobile digits. Print it each match morning and again after
counter sales. The numbers are easy to guess, so staff must match the name too and tick each person off. Each sheet also prints a last option for
a long queue: the code, the first and last number really given, and the numbers that must not enter. It cannot spot a copied or
made-up number, because everyone with a ticket knows the code. When scanning works
again, enter the ticked numbers under **Save entries from paper**, or those tickets still scan as unused. The lists hold
customer details, so destroy them after the event.

**Scanned tickets** in the admin counts the people let in at each gate on a match day, next to the tickets that came or can still come.
Below it is everyone who came in, with the time and the login that scanned them, for Excel or print. A COMPLIMENTARY PASS counts at
the gate it is for. Refused scans are not counted.

**Bookings > Ticket list** has one line per ticket: number, buyer, mobile, coupon, secret code and agent. It can be searched, downloaded for
Excel and printed as a master list with a box for each match day. It has full mobile numbers, so only admins can open it.

**Print tickets** in the admin makes an A4 PDF with 1, 2, 4 or 8 tickets on a page, always in number order, with lines to cut
along. **Auto** prints a match day, a category or a range of numbers. **Manual** prints only the numbers staff tick or type. One file holds up to 400 tickets.

**Agents** in the admin tracks the printed paper coupons: team leaders, their agents, the books each agent has, the coupons
sold and the money received. Each price has its own book and coupon numbers. A ₹1,000 coupon is a Gallery season
ticket and a ₹1,500 coupon is a Chair season ticket (`src/coupons.ts`). The scanner cannot read a paper coupon.
**Issue tickets** gives a season QR ticket to a person who already bought a coupon: choose the agent, then the coupon number.
An admin can save the buyer's name and mobile number on a coupon under **Agents**. That coupon counts as sold, and anyone who
issues tickets then only clicks it.
A ticket is given only when its money is confirmed, by cash or UPI, and that money is saved as the agent's payment. One UPI
reference can cover several buyers of the same agent. It needs the real event and every match day published, with seats left on each day.
Cancelling that booking makes the coupon unsold again. **Print tickets** can print one agent's tickets with their coupon numbers.

**Tournament setup** has two buttons that start off for the real event. **Selling by us** lets staff sell to a customer who has
no coupon. **Daily ticket inventory** offers daily tickets: while it is off the choice disappears for customers and staff, and
daily orders are refused. Each day still needs its seats, because season tickets use them.

An empty list can be filled from a CSV file with one line per book: leader, agent, mobile, price, book,
first coupon, last coupon. Keep that file out of Git, because it holds people's mobile numbers.

Each scan of a real ticket shows the name and mobile number of the person who booked,
so staff can check them. The recent scan list and scan history leave them out.

Two rising notes mean allowed. Two low buzzes mean refused or no connection.
An allowed scan then says "Welcome" and the booker's first name, unless **Say the customer's name** is off on that phone. It uses only voices
stored on the phone, so names are not sent to a speech service. Without such a voice, only the notes play.
Phones play sound only after the first tap, and an iPhone in silent mode may stay quiet.

Manual codes are off until an admin turns them on at `/admin`. Each change is
recorded in `audit_log`. A staff member is stopped for 15 minutes after 20 wrong
codes. With simulated payments enabled, the scanner accepts test tickets. The
scanner always uses today's date at the venue, so use the test event
(`npm run test:event on`) to practise on any day.

## Rescheduling and cancelling a match day

In `/admin`, **Tournament setup → Match days → Reschedule or cancel** needs a note for customers. Only admins can do it,
and each change is recorded in `audit_log`.

- **Move** changes the date or gate times and extends the tournament dates when needed. Tickets, season passes and
  WhatsApp drafts follow with the same QR and manual codes. The old date stops working.
- **Cancel** closes the day and moves unused daily tickets and the printed allocation to another published match day,
  if it has enough places. Season passes keep their other days. A pass with no other day left moves too. This cannot be undone.

People who already entered can come in once more on the new date, unless the admin turns that off. Their first entry stays
in the booking history but no longer counts. New gate times on the same date do not allow a second entry. A change waits while an online customer is paying
for that day. The website, booking page and newly downloaded PDFs show the new date and the note.

**Tell customers** lists everyone affected with a prepared WhatsApp message. Staff press send for each one. The list
records that a message was opened, not that it was sent.

## Office tools

**Bookings** in `/admin` searches by reference, ticket number, name,
email or mobile, and can list only the WhatsApp order drafts or the payment problems still to settle.

| Action | What it does |
|---|---|
| Get the ticket link | Shows the customer's existing private link to copy, or to send from the staff member's own WhatsApp or email app. Also shows each ticket, to download as a PDF or PNG. Phones can share the PDF. The app itself sends nothing. |
| Block / unblock a ticket | Needs a reason. Blocking stops entry and removes the ticket from the PDF. Payments and past entries stay, and the place does not go back on sale. |
| Mark as settled | Closes a payment problem with a note. Make any refund in the Razorpay dashboard first. |
| Check with Razorpay | Reads the latest payment status for the booking. |
| Download bookings (CSV) | Exports paid bookings and payment problems. It contains customer contact details, so store it safely. |

**Staff accounts** creates admin, gate scanner and ticket issuer accounts with a generated password that is shown
once. A new password or turning an account off signs it out everywhere at once. Only the
super admin can add, reset or turn off admins. Nobody can change the super admin here. That
account is created with `npm run staff:create`.

Link, block, settle, export and account actions are recorded in `audit_log`, without
links, ticket codes or passwords.

## Requests

Send mutations from the origin configured in `APP_ORIGIN`. Non-browser clients must include that exact `Origin` header and preserve the session cookie. Dates use YYYY-MM-DD and gate times use local HH:mm or HH:mm:ss. The match-day endpoint creates dates only. Ticket email, the paper outage register and rescheduling are subsequent phases.

Run `npm test`, `npm run typecheck` and `npm run build` to verify the app. Database tests run when `TEST_DATABASE_URL` names a separate database ending in `_test`. Every table in it is dropped on each run. Open http://localhost:3000 for the public booking preview. The event details and prices in the preview are sample data. Running the preview does not require MySQL.

