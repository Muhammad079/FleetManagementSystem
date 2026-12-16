# Bus operations control

Web app for a school bus operator, used by three people (owner, operations manager, accountant): daily logs, approved money entries, payroll, bank statement reconciliation, and a profit dashboard per bus, driver and assistant. It implements the SOP: process first, no one approves their own entry, every entry has a receipt or bank reference, months can be locked, every change is logged.

**The data in this package is invented demo data** (68 buses, Oct to 15 Dec 2026, one fake bank statement in `data/`). Use it to walk the owner through the screens. Do not put real data into a demo database. A live installation starts empty.

## Try it on a computer (2 minutes)

Needs Node.js 20 or newer.

```
npm install
npm run seed          # builds data/busops.db with demo data
TODAY=2026-12-15 npm start     # Windows PowerShell: $env:TODAY="2026-12-15"; npm start
```

Open http://localhost:3000. Demo logins (password `demo1234` for all): `owner`, `ops` (operations manager), `accountant`.

To see reconciliation, sign in as `accountant` or `owner`, open Bank check and upload `data/demo_statement_nov2026.pdf` (or `.csv`). It will show a few planted problems: an unknown AED 18,500 transfer, a cheque with no record, a duplicate workshop payment, a short-paid parent fee, and a fuel card total that is higher than the logged fills.

## Go live on Hostinger (Business plan, Node.js app)

1. In hPanel, create a **MySQL database** and user. Note the database name, user and password.
2. In hPanel, add a **Node.js web app**. Upload this folder (without `node_modules` and without `data/*.db`), set the startup file to `server/index.js`, and run **NPM install**.
3. Add these environment variables (see `.env.example`): `NODE_ENV=production`, `JWT_SECRET` (a long random string), `COOKIE_SECURE=1`, `DB_CLIENT=mysql`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. Do not set `TODAY`.
4. Create the real users from the Hostinger terminal or SSH. Start with the owner:
   `node tools/create_user.js owner "Owner name" owner "a-long-password"`
   then `ops` (role ops) and `accountant` (role accountant) the same way. One account per person, so the audit log means something.
5. Do **not** run `npm run seed` on the live database.
6. Sign in as the accountant and the operations manager and start entering data one record at a time (see "First week" below). There is no Excel import.
7. Turn on HTTPS for the domain. Take a database backup before the first month is closed, then at least weekly. Receipt photos are stored inside the database, so a database backup covers them.

## First week (everything is entered in the app)

1. **Accountant:** Setup, add each supplier you rent buses from. Then Rates: set the monthly fee for each school (new students pick it up automatically).
2. **Operations manager:** Buses and routes, Add bus (own bus, or a supplier bus with its package type and the supplier's name typed in, exactly as the bank shows that supplier as the recipient; seats are set per bus). Then Staff register, add drivers and assistants and give each a bus. Then Students, add each student against a bus. Codes (BUS-001, E001, S0001) are created by the app.
3. **Accountant:** enter the yearly insurance and registration on own buses, and any bus or student whose rent or fee differs from the rate. In the Staff register enter pay and pay mode. In Students enter each fee. Each of these goes to the owner as a request.
4. **Owner:** Approvals, Changes. Check the list, then Approve all, or approve or reject one by one. Until a request is approved the old value (zero) stays in force, and the Summary shows what is still missing.
5. Daily: the operations manager fills the daily log and enters fuel, maintenance and fines with a photo of the receipt. The accountant approves those entries and records parent fees and other payments. The owner approves the accountant's entries.

If a school is closed, use "No school today" on the daily log page. It marks every unlogged bus in one go.

## Who sees what

- **Owner:** Summary first (what needs attention, what is going well, each line opens its detail), then buses, drivers, bank check, payroll including cash salaries and the daily log, read only. The owner **only approves or rejects**: the accountant's entries, and requests to change fees, pay, rent and settings. Also locks and reopens months and can void an approved entry. The owner enters no data.
- **Operations manager:** all data entry for the fleet: daily log, buses, drivers and assistants, students, fuel, maintenance and fines (receipt photo required). Sees all bus, route and driver data. Sees no money (profit, salaries, fees, bank).
- **Accountant:** all data entry for money: school fee rates, supplier contracts (which buses, which package, rent per bus; compared each month with the approved supplier payments), parent fees (picked from a search list by student code), other payments, payroll and cash salaries, suppliers, bank statement upload. Approves the operations manager's entries. Sets fees, pay, rent and settings, but each of those takes effect only after the owner approves.

No one approves an entry they entered. Every entry needs a receipt number or bank reference. A cash entry, and every entry by the operations manager, also needs a photo or PDF of the receipt.

## What is solid and what is not yet proven

- Tested here: login, role permissions for all three roles, no self-approval, maintenance limit, month lock and reopen, cash payroll sign-off, daily log, bank upload with integrity check and matching (SQLite), the add and edit forms for buses, staff, students and suppliers, the change-request approvals, receipt upload and viewing, an empty database on every screen for every role, and the screens at desktop and phone width.
- **Not tested: MySQL.** The same SQL is used for both databases, but it has only run on SQLite. Expect to fix small things on the first run against MySQL. Test with a throwaway database first.
- **Bank PDF:** the reader now handles one real bank layout (RAKBANK current account, newest first): 146 lines, opening, closing and totals prove exactly. Other banks may need a small adjustment. Bounced direct debits and returned cheques, bank charges, loan instalments and transfers from the company's other account are explained automatically. The integrity check refuses anything it misreads, so errors are caught, but your bank may need a small adjustment. Send one real statement (account numbers masked) and the reader can be tuned to it. CSV or Excel exports from online banking are the safest route in the meantime.
- Dashboard thresholds (what counts as red or yellow, fuel flag, overhead per month) are starting values. The accountant can ask to change them in Setup; the owner approves.
- Light theme only.

## Files

- `server/` Express API, `calc.js` profit and flags, `recon.js` statement reader and matcher
- `public/` the screens
- `tools/make_statement.js` builds the demo statement; `tools/create_user.js` creates real users (`node tools/create_user.js <username> "<Full name>" <owner|ops|accountant> <password>`, at least 10 characters)
- `data/` demo statement (CSV and PDF)

## Safety notes

- Use a long random `JWT_SECRET`. The app refuses to start in production with the default.
- Use `COOKIE_SECURE=1` only over HTTPS. Change the demo passwords or never create demo users on the live database.
- Five wrong passwords lock that username and address for 15 minutes. Everyone can change their own password from the header.
- Student records use codes, not names. Enter only the last four digits of a bank account.
- Do not run `npm audit fix --force`.
