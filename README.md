# Fresh Maker: inventory, indents, supply and finance

A web app that works on phones, tablets and desktops for a beverage-ingredients supplier (46 clients, 168 sites). It tracks vendor purchases, local-market buys, warehouse-to-site dispatches, daily consumption, real-time stock, next-day requirements, indent approvals, vendor/client payments, attendance and staff deployment.

**Stack:** React 19 + TypeScript + Vite (client) · Node.js + Express 5 + TypeScript (API) · PostgreSQL 14+

```
freshmakers/
├── client/              React + Vite app (src/pages, src/components, src/lib)
└── server/
    ├── db/schema.sql    Full schema, views and indexes
    ├── db/seed.ts       Realistic demo data (30 days of history)
    └── src/
        ├── lib/         db, auth/role scoping, stock ledger, CRUD factory
        └── routes/      masters, inventory, operations, finance, people, analytics
```

## Quick start

Prerequisites: Node 20+ and PostgreSQL.

```bash
createdb freshmakers
cp server/.env.example server/.env        # set DATABASE_URL and JWT_SECRET
npm run install:all
npm run db:reset                          # creates the schema and loads demo data (deletes existing data)
npm run dev:server                        # API on http://localhost:4000
npm run dev:client                        # app on http://localhost:5173 (proxies /api)
```

Tests: `npm test` runs the API end to end against a throwaway local database (`<your database>_test`, created and dropped each time). It refuses to run against a database that is not on this machine.

Production: `npm run build && npm start`. One Node process serves the API and the built app on `PORT`. See *Running in production* for the settings it needs.

**Demo logins** (password `Fresh@123`): `barista`, `manager`, `supervisor`, `opshead`, `cbo`, `scm`, `finance`, `vendor`, `admin` — all `@freshmakers.in`. The login screen has one-tap buttons for each.

## How the brief maps to the app

| Brief | Where it lives |
|---|---|
| User flow Barista → Manager → Supervisor → Ops Head → CBO → SCM → Vendors → Finance | Indent approval chain (configurable in *Users & access*), SCM fulfilment, vendor portal, finance |
| Site linkage Ingredients → Sites → Customer company → Region | `items` → `sites` → `clients` → `regions`; every dashboard and report can be sliced by region, company or site |
| Goods: Supply / MRP / Store purchase, with rates | `items.category`, vendor buy rates, client sell rates (both keep a dated history), MRP pricing for MRP goods |
| Inventory → consumption → indent (future date) → fulfilment (warehouse + outside purchase with rates) → real-time stock | Daily consumption, Indents, Dispatches, Local purchases, Purchase orders/GRN. Everything posts to one **stock ledger**, so stock is always current |
| Dashboard: RM supply & consumption trend, indents open/closed, payment status (vendor & RM-wise) | Dashboard (region / company / site / goods type / item / date range). The date range is always on screen, with *Yesterday*, *Today* and *Tomorrow* as well as 7D, 30D, 90D and MTD; indents count by the day they are needed and GRNs by the day received |
| Reports with slicers | Reports: 11 datasets, grouping by any mix of dimensions, chart, CSV export |

### Covered requirements
- **Buy from vendors vs dispatch to sites**: POs, GRNs, dispatch reports
- **Ordered vs received**: PO lines track ordered, received, rejected and pending quantities. Sites confirm the quantity actually received from each dispatch, and shortages are flagged
- **Local market purchases for shortages**, with the price paid and the payment mode (cash/UPI paid immediately, credit becomes a payable)
- **Daily site usage and wastage**, entered as a quick grid per site per day
- **Stock available and tomorrow's requirement**: a planner uses average use × days of cover + reorder level − stock − in transit − already indented, and can raise the indents in one click
- **Purchase and selling prices**: vendor rates, client rates, a margin report, and a vendor vs local-market price comparison
- **Vendor payment terms, payments to vendors, payments from clients**: bills are created automatically from GRNs and local purchases, with due dates from the terms. Invoices are created automatically when a site acknowledges a dispatch. Part payments and ageing are supported
- **Attendance and deployment**: per-site daily sheet (P/A/HD/L/WO/OT), monthly summary with payable days and estimated wages, deployment history, coverage gaps
- **MOQ and reorder alerts**: a PO below MOQ, or at a rate different from the agreed one, needs explicit confirmation. Site and warehouse reorder levels can be overridden per site

### Enhancements beyond the brief
- **Role-based data scope**: baristas, managers and supervisors see only their assigned sites, an ops head sees their region, a vendor sees only their own POs and bills
- **Vendor portal**: vendors acknowledge POs and track their bills and payments
- **Alerts centre**: reorder (site and warehouse), overdue indents, unacknowledged dispatches, missing consumption entries, late POs, expiring batches, vendor dues, client collections, approvals waiting on you
- **Inventory tools**: stock ledger with running balance, physical stock count with automatic adjustments, site-to-site and warehouse transfers, batch/expiry capture at GRN, days-of-cover, weighted-average costing
- **Safeguards**: no negative stock, no future-dated consumption, indents cannot have past required dates, overpayment checks, audit log, login throttling
- **Phone-first design**: bottom tab bar per role, tables turn into cards on phones, filters collapse, dialogs become bottom sheets, dark mode

## Masters import and export
*Setup → Masters* lists every master with **Template**, **Export**, **Import** and **Manage** actions. Files are CSV (opens in Excel; save as "CSV UTF-8"). The same **Template / Export / Import** buttons are also at the top of each master page (and on *People → Staff & deployment* for employees and deployments).
- Import upserts on the natural key (code, or vendor/customer + item + effective date for rates). Blank cells keep the current value on existing records.
- Each template starts with a row of notes and one or two example rows (an item and a milk product, a supplier and a dairy).
- **Milk products** are imported with the Items file: *Milk Product* = Yes, *Unit* = LTR, and a category that is direct from the vendor.
- **Products Supplied** in the Vendors file lists item codes separated by `;` and replaces the vendor's list; blank keeps it and `ANY` clears it. **Sites Served** works the same way with site codes. The *Vendor products* file adds one product per row.
- Every import is previewed first and is all-or-nothing: one bad row means nothing is saved.
- Masters covered: regions, payment terms, customers, sites, warehouses, goods types, units, item categories, items, vendors, vendor and customer rates, employees, deployments (employee + site + from date; overlapping deployments are refused) and site reorder levels (site + item), and vendor products (vendor + item).
- Import in dependency order: Regions and Payment terms → Customers → Sites; Items → Vendors → rates and vendor products; Employees and Sites → Deployments; Sites and Items → Site reorder levels. Rows starting with `#` are ignored, so template hint and example rows are safe to leave in.
- Import and export follow the role access table; site-scoped users only export and import their own sites. Users (logins and passwords) and the hierarchy map are not included.

## Roles, access and audit
- *Setup → Users, roles & access* manages logins, custom roles and a View / Edit table per role. The server enforces the table on every request. Admin always has full access, and only an admin can change role access.
- Built-in role codes still drive workflow (indent approval stages, SCM fulfilment). Custom roles get permissions and a data scope (all sites, region or assigned sites) but are not approval stages.
- *Setup → Audit log* shows every create, update and delete with who, when, and before/after values. Database triggers record it, covering every table except the stock ledger (derived from audited documents) and document counters; the log itself cannot be edited.
- **Adding staff:** *Users, roles & access → Add user* is the only place to add a person. Saving creates the login and a linked employee record together (code, designation, phone, joining date, salary, room rent). *Reports to* is required for everyone except Admin, Ops Head, CBO and vendors; it is kept on their employee record and decides who approves their milk indents. *Edit user* changes Reports to but no longer offers to relink the employee record. A blank employee code takes the next number, a blank designation follows the role, and with no username or email the person signs in with their employee code. Vendor logins get no employee record. The Employee master edits existing staff only, and its CSV import updates existing codes only.
- An employee has one login. For an employee who has none yet, press **Create login** in the Employee master, or pick them under *Employee record* when adding the user. A one-time password is shown once; staff choose their own password at first sign-in. Admins can also **Reset password** from Users. Changing a password signs the person out everywhere else, and making an employee inactive blocks their login.
- Site staff automatically see the site their employee record is deployed at today, in addition to any sites assigned on their login.
- One-tap demo logins appear only in local development. A public demo site can show them by setting `VITE_SHOW_DEMO_LOGINS=true` when building the client.
- Upgrade an existing database with `npm --prefix server run db:migrate`. It only adds to the schema and keeps your data.


## Supply workflow
Each **item category** has a supply route. An indent that mixes routes is split into one indent per route when submitted.

| Route | Flow |
|---|---|
| **Via warehouse** (e.g. coffee) | Supervisor raises indent → Ops Head approves → Warehouse Executive creates a **delivery challan (DC)** from warehouse stock, partial quantities allowed → SCM Manager approves the DC (stock leaves the warehouse) → site **GRN** confirms what arrived → customer invoice is raised automatically |
| **Direct from vendor** | Supervisor raises indent → Ops Head approves → SCM Manager approves → vendor delivers → site **GRN** records vendor, quantity and rate (stock in, vendor bill created) |
| **Buy locally** | On *Milk indents*, the site uses **Buy locally** for milk its mapped vendors supply → the milk indent is approved at once under *Local Vendor* → the ordinary site **GRN** records quantity, rate, payment, time and photos (stock in, bill created, and paid unless *Pay later*) |

- **Received short:** an indent whose GRN is below the ordered quantity shows as *Fulfilled with less qty*; the rest can still be received until the indent is closed. The milk indent PDF shows ordered and received litres once a GRN is in.
- **Warehouse stock** comes in on a **PO to a vendor** and its **GRN into the warehouse**, and from site transfers back to the warehouse. It goes out on approved DCs.
- **GRN photos:** up to 4 photos (bill or goods) can be taken or uploaded while entering a site GRN, a PO GRN or a DC receipt. The app shrinks them before sending; they are stored in the database and opened from the GRN.
- **Transfers** run site → site or site → warehouse. A supervisor submits; stock moves only when the SCM Manager approves.
- **PDFs** are available for POs, GRNs, DCs, site GRNs and invoices. The company name, address and GSTIN on them are set under *Users, roles & access*.
- **Masters** for goods types, units, item categories (with route) and payment terms. Item names must be unique.
- **Employees** have a monthly salary, a room rent allowance and a "Reports to" supervisor. A supervisor enters attendance for their team under *Attendance → My team*. Estimated pay = salary × payable days ÷ days in month + room rent.
- **Sales:** invoices are raised automatically on site GRN of a DC, or created by hand (items or free-text lines). Customer payments, ageing and payment terms are under *Sales*.
- **Hierarchy map** (*Setup → Hierarchy map*): a reporting tree whose positions are employee designations (the same list as on the user form), e.g. Ops Head › Supervisor › Site Manager. Each site belongs to one position and employees are mapped to positions (logins without an employee record can be mapped too). A login sees every site in its employee's positions and all positions below them, on top of any sites assigned on the login. Because sites hang off positions rather than people, they stay visible when an employee leaves or a login is disabled; map the replacement to the same position. An inactive position only stops its own people; its sites still roll up to the positions above.
  - **Designation levels** tab: set who each designation reports to (e.g. Barista › Site Manager › Supervisor › Ops Head). A position added under another defaults to the designation that reports to it, *Sits under* lists positions of the expected designation first and flags a mismatch, and the Positions tab notes positions that sit under a different designation. Loops are refused. Saved in app settings (`designation_hierarchy`); needs hierarchy edit access.
- **Deploy employee** takes several sites at once (one deployment per site); a site the person is already deployed at for that period is skipped.
- Site lists show *site code - site name - customer*, sorted by code.

## Milk
- **Milk products** are items ticked *Milk product* in the Item master; their unit must be litres (LTR). The tick is set by itself for a new item named "milk", in litres, in a direct-from-vendor category. The New milk indent page offers the milks supplied by the vendors mapped to the site (Vendor master → Sites served and Products supplied), whether or not they are in stock; a site with no vendor mapped can order any milk. On the New milk indent page each milk is added from a dropdown; its quantity is typed in whole litres.
- **Whole litres only:** milk is ordered, approved and received in whole litres, with no ml. The quantity box takes digits only, flags anything else ("Whole litres only"), and the server refuses part litres. There is no millilitre unit. `npm run db:migrate` cuts milk already saved with ml back to its litres (at least 1 L) through the same correction an admin makes, so the stock, vendor bill, payment and indent follow.
- **Vendor products:** *Vendor master → Products supplied* lists what a vendor supplies. Once a vendor has products listed, POs and site GRNs for that vendor offer and accept only those. A vendor with none listed is not restricted. The list can also be imported (*Vendor products*).
- **Sites served:** *Vendor master → Sites served* lists the sites a vendor delivers to. A vendor with sites listed is offered and accepted only for those sites (site GRNs and POs to a site); a vendor with none listed serves every site.
- **Rates on a site GRN:** the vendor's agreed rate for the receipt date is applied by the server and not shown. A rate is asked for only when none is agreed with that vendor. The site GRN PDF shows rates only to people who can view vendor rates or payables.
- **Needed on:** milk can be ordered for today or any of the next 7 days, so a holiday can be skipped. Choose the day from the *Needed on* list; the Milk indents page has *Today*, *Tomorrow* and *Later day*. Other products can be ordered for any later date, and the planner leaves milk out of indents more than 7 days ahead.
- **Confirm before submitting:** *Submit indent* first shows the day it is needed on (with a warning when it is not tomorrow), the site, the vendor and each quantity with the total. *Confirm and submit* sends it; *Go back and change* returns to the form.
- **Supervisor:** the Milk indents list, its CSV, the milk indent PDF and the milk report CSV show the supervisor deployed at the site on the day the milk is needed (else today). The two CSVs also give who applied each indent and when (*Applied by*, *Applied at*, India time), and the PDF names who applied in its heading.
- **Flow:** Barista or Supervisor raises a milk indent (site, date, and a quantity against any of the milk products) → it goes only to the person they report to (*Reports to* on their user), who approves it, one by one or several at once; if that person has no active login it goes to any Ops Head, as before; an Ops Head's or admin's own milk needs no approval → vendor delivers → site GRN adds the stock and creates the vendor bill. There is no SCM step. Nobody picks a vendor on the indent: it is filled in when exactly one vendor supplies everything on it to that site (a vendor mapped to the site comes before one with no sites listed), and otherwise chosen on the site GRN, which then lists only that vendor's milks at their agreed rates.
- **PDF lists:** *Milk → Milk indents* shows the approved milk by vendor on the Approved and All tabs, with a PDF for each vendor holding only their sites and products. Until an indent has a vendor it goes by the vendors mapped to the site, product by product; a product two of them supply is listed under “A or B”. Milk bought locally is left out. *Download PDF* beside the filters gives the list as filtered; indents still waiting are marked “Not approved yet”.
- Milk on a general indent or from the planner is moved to its own milk indent on submit.
- **Access:** *Milk indents* and *Milk reports* have their own rows under *Users, roles & access → Roles & access*, separate from other indents and reports. *Buy locally* (the button on Milk indents, which also needs *Milk indents* view) and *Local purchases* (the purchase history page) are two separate rows too. For a milk-only role, tick those two plus *Site GRN* for whoever receives the milk, and untick the rest; the menu, alerts and home page follow.
- **GRN time:** every GRN (site, PO and DC receipt) records the time the goods arrived as well as the date. It starts at the current time and is printed on the PDF.
- **GRN remarks:** the site GRN and the PO GRN have a *Remarks / notes* box (up to 1000 characters) for short supply, damage and the like. On a site GRN it is required when, after it, less than ordered has been received of anything that vendor supplies; the server refuses the GRN (or an admin's correction) without it. It shows in the GRN lists and on the GRN PDF.
- **Milk reports:** daily consumption, ordered against received, purchases, stock, vendor bills and dues, and vendor payments, with the usual grouping, filters and CSV. On *ordered vs delivered*, *Purchase rate* is the rate on the GRNs, not an average: one rate, or lowest to highest (e.g. ₹55.00 – ₹56.00) when the rows grouped together were received at different rates. The chart (such as *Litres ordered by Customer*) has *Collapse* / *Expand*, remembered on that device.
- **Admin corrections:** an admin sees *Edit* on any submitted indent and on each site GRN. On an indent they can change the day it is needed, the note and each product's requested and approved quantity, add products of the same kind, and take off products with nothing received; the change is listed in the indent's history as *Edited*. On a site GRN they can change the date, time, bill number, remarks and each product's quantity and rate; the site's stock, the vendor bill (amount, GST, dates), a payment made at purchase and the indent's status are corrected with it. Every change is in the audit log.

## Problems and logs
- **Report a problem** (at the bottom of the menu, for everyone) sends a description together with the page, the last 30 steps in the app and the device. The person gets an 8-character reference.
- **Problem log** (*Setup → Problem log*) lists those reports, screens that crashed and server errors. Every unexpected error shows the person a reference; search for it there to see who, where, what was sent and the technical detail. Use *Copy details* to pass it to a developer, then *Mark resolved* with a note. Open problems also appear under Alerts. Only admins see it unless another role is given access.
- Repeats of the same problem for the same person within a day are counted on one row. Entries are kept for 120 days. Passwords, tokens and photos are removed before anything is saved.
- **Server log:** one JSON line per request (reference, person, role, path, status, time taken), plus sign-ins, slow requests (over 3 seconds) and errors. On Vercel, open the server project → Logs and search for the reference. Vercel keeps these for a limited time; the Problem log is the lasting record.

## Running in production
| Server setting | |
|---|---|
| `DATABASE_URL` | Required. The PostgreSQL connection string |
| `JWT_SECRET` | Required. A long random value (32 characters or more). The server will not start with the example value. Changing it signs everyone out |
| `CORS_ORIGIN` | The app's address, or several separated by commas |
| `LOG_LEVEL` | `debug`, `info` (default), `warn` or `error` |

- **Releasing:** run `npm --prefix server run db:migrate` against the live database first, then push. Migrations can be run again safely.
- **Health check:** `GET /api/health` returns the running version and database response time, or 503 when the database cannot be reached. Point an uptime monitor at it.
- **Region:** `server/vercel.json` runs the server in Sydney (`syd1`), next to the database. Change it if the database moves.
- **Content security policy:** `client/vercel.json` limits what the app may load. A new outside script, font or image source has to be added there.
- **Backups:** the app does not make its own. Use the database host's restore feature and check how far back your plan allows.

## Key business rules
- **Approval chain** (default Ops Head; configurable under *Users, roles & access*): stages at or below the raiser's role are skipped, and direct-from-vendor indents also need the SCM Manager (milk does not; it stops at the Ops Head). Approvers can reduce quantities, reject (a reason is required) or send back to draft. Status moves to Partial or Fulfilled automatically.
- **Stock** is the sum of `stock_ledger` movements: OPENING, GRN, LOCAL_PURCHASE, DISPATCH_OUT/IN, CONSUMPTION, WASTAGE, ADJUSTMENT, TRANSFER_OUT/IN.
- **Dates**: "today" on the server is the date in India (Asia/Kolkata), wherever it is hosted.
- **Client billing** uses the client-specific rate on the dispatch date. If there is none, MRP is used for MRP goods and the standard sell rate otherwise.

## API overview (all under `/api`, JWT bearer auth)
`auth/login`, `auth/me` · `lookups` · CRUD: `regions`, `clients`, `sites`, `warehouses`, `items`, `vendors`, `vendor-rates`, `client-rates`, `employees`, `deployments`, `users`, `site-item-settings`, `settings` · `stock`, `stock/ledger`, `consumption(/sheet)`, `stock-counts`, `transfers`, `planner` · `indents` (+ `/:id/submit|approve|reject|send-back|cancel|close`, admin `PUT /:id/admin`) · `site-receipts/:id` (admin `PUT`) · `milk/indents`, `milk/approve` · `purchase-orders` (+ `/:id/grn|ack|cancel|close`) · `local-purchases` · `dispatches` (+ `/:id/receive|cancel`) · `finance/vendor-bills|vendor-payments|client-invoices|client-receipts|ageing` · `attendance(/sheet|/summary)`, `deployment-gaps` · `dashboard`, `alerts`, `reports/:key` · `master-data` (+ `/:key/template|export|import`) · `problems`, `client-errors`, `health`
