# House Calendar

I built this private calendar for friends as a tool to manage checkins at a shared property... Hosted for now on a free tier firebase account, and uses google authentication.

A private, minimal availability calendar for one rental. The browser app uses Google sign-in; trusted Firebase Functions authorize calendar edits and record an append-only activity history. Firestore client writes are denied by default.

![June 2027 sample: two week-long stays with a Cleaner's Day turnover between them](docs/screenshot-june-2027.png)

Each night can be marked **Reserved**, **Cleaner's Day**, **Blocked**, or **Available**. A Cleaner's Day marks a turnover or cleaning day; it is not a reservation and is left out of the downloaded `.ics` file.

## Run locally

Requirements: Node.js 20+, npm, and Java 11+ for the Firebase emulators.

1. Copy `.env.example` to `.env.local`.
2. Install dependencies with `npm install` and `npm --prefix functions install`.
3. In one terminal, run `npm run emulators`.
4. In another terminal, run `npm run dev` and open the local URL Vite prints.
5. Add the first local admin to the emulator database:

   ```sh
   INITIAL_ADMIN_EMAIL=you@example.com GCLOUD_PROJECT=demo-house-calendar FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run bootstrap:admin
   ```

The admin then signs in using Google through the Auth emulator and approves member addresses in **Manage**. Approved members can view the calendar. Add Gmail addresses to one of the six reservation groups to grant edit access to that group's assigned months; group membership does not approve an account. Addresses can be grouped before their first sign-in. Emulator data is local and separate from production data. The Auth emulator may show a local confirmation page for the simulated Google account.

To preserve emulator data between runs, use the Firebase CLI `--import` and `--export-on-exit` options with a local data directory. Do not store emulator exports containing personal email addresses in source control.

## Prepare an internet deployment

Before deploying, set your property's name, location (used for the weather card), and coordinates in the constants at the top of `src/App.tsx`, adjust `propertyZone` to your time zone, and replace `public/banner.jpg` with your own banner image.

1. Create a Firebase project and enable Google as an Authentication provider. Set its authorized domains for the final site. Create the default Firestore database in `us-east4`; callable Functions are deployed to the same region.
2. Change the default project in `.firebaserc` to that Firebase project. Replace `.env.local` values with that project's web app configuration and set `VITE_USE_EMULATORS=false`.
3. Install and sign in to the Firebase CLI, and run `gcloud auth application-default login` for the deployment administrator account. Never put service-account credentials or private keys in the web app or repository.
4. Seed the first administrator with those Application Default Credentials:

   ```sh
   INITIAL_ADMIN_EMAIL=you@example.com GCLOUD_PROJECT=your-project-id npm run bootstrap:admin
   ```

5. Enable a daily Firestore backup and verify it exists before relying on the hosted calendar. For example, with the `gcloud` CLI:

   ```sh
   gcloud firestore backups schedules create --database='(default)' --retention=14w --recurrence=daily --project=your-project-id
   gcloud firestore backups schedules list --database='(default)' --project=your-project-id
   ```

   Firestore supports daily or weekly backup schedules and a maximum retention of 14 weeks. Record the restore procedure and project location alongside your deployment notes. See [Firestore backup and restore](https://cloud.google.com/firestore/docs/backups).
6. Run `npm run deploy` to build and deploy Hosting, Functions, Firestore rules, and indexes.

Deploy Functions, rules, and the first admin before sharing the hosted URL. After deployment, rename the six groups, approve each person's Google account, add each Gmail address to at most one group, assign months to groups, and choose the year's manually assigned group. The two-month count is an admin guideline and is not enforced. Existing month assignments stored with the former individual-editor format are not automatically converted; reassign those months to groups before relying on edit access. The production project is not provisioned by this repository; Firebase project setup, OAuth configuration, billing, and backup scheduling are deployment prerequisites.

## Security notes

- Only verified Google identities listed by an admin can establish an app session.
- All calendar, assignment, group, access, and audit writes pass through server Functions. Functions validate membership and month permissions themselves; Admin SDK writes do not use Firestore Security Rules.
- Approved members may read the full calendar, assignments, and group names and Gmail addresses. Only admins can retrieve audit history or manage account approvals, group memberships, and month ownership.
- Non-admin range changes require access to every month containing an occupied night. Checkout is excluded from the stay. One edit can cover at most 499 nights to keep its availability writes and audit entry in one Firestore batch.
- Each reservation is assigned a server-generated identity so adjacent stays export as separate events. The top-bar download creates a current-calendar-year `.ics` file for Google Calendar and Outlook, including completed stays and reservation notes. Notes are included in a downloadable file; do not put sensitive personal information in them.
- Hosting config sets common browser security headers. Review OAuth authorized domains and Firebase project access before launch.

## Emulator security tests

The security suites exercise the Firestore rules and callable Functions against an isolated Firebase emulator set on alternate local ports. They do not touch the data used by the manual local app flow. Run:

```sh
npm run test:security
```

The suite covers unauthenticated, unapproved, and password-only sign-in, Firestore default-deny reads and writes, admin-only access changes, separate account approval and group membership, unique Gmail group membership, unassigned and cross-month edits, atomic rejection of an unauthorized multi-month edit, and access revocation while a member remains signed in. The app revalidates the callable session every 30 seconds because Firestore does not reliably terminate existing snapshot listeners when a referenced membership document changes. Test fixtures use unique identities and paths and are cleaned up after each run.
