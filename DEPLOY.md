# Resource Requirement Definition, deployment

Frontend: static HTML in `docs/`, hosted on GitHub Pages
Backend: Google Apps Script web app, code in `apps-script/Code.gs`
Database: a Google Sheet in Prowesstics' Google Drive

## How access works

- Anyone with a valid email address plus the common access code can sign in
- Each email gets its own separate record in the Sheet
- One admin code opens the Prowesstics view: the response register and Excel export
- The two codes are held in the private Sheet's Settings tab, never in the page source

## Set up the Google Sheet, one time

1. In Google Drive, create a new Google Sheet, for example "Resource requirement responses"
2. Extensions, Apps Script. Delete the sample code, paste all of `apps-script/Code.gs`, save
3. In the toolbar pick the function `setup` and click Run. Review permissions, Allow.
   This adds a Settings tab to the Sheet and creates the token secret automatically
4. In the Sheet's Settings tab type the two codes in column B:
   B1 client access code, B2 Prowesstics admin code. They must differ
5. Deploy, New deployment, type Web app
   - Execute as: Me
   - Who has access: Anyone
   - Deploy, copy the Web app URL
6. Put that URL in `docs/config.js` between the quotes and push to `main`

Codes can also be set as Script Properties ACCESS_PIN and ADMIN_PIN, which take priority
over the Settings tab. Keep the Sheet private: anyone who can open it can read the codes.

## Hosting

GitHub Pages publishes the `docs/` folder of `main` (Settings, Pages, Deploy from a branch).
Live: https://harish-e-g.github.io/prowesstics-resource-requirement/

## Changing the codes later

Edit the Settings tab (or Script Property). It takes effect at once, no redeploy.

## Changing the backend code later

Edit Code.gs in the Apps Script editor, then Deploy, Manage deployments, edit the existing
deployment and choose New version. The URL stays the same.

## The Sheet

- Summary: one row per respondent with progress, submitted time and lock state
- Responses: every question and answer for everyone
- Store: the raw saved records the form reads back. Do not edit by hand

The admin view's Excel export still produces the same workbook as before.

## Routes

The form posts JSON `{route, method, query, token, body}` to the web app URL.

- `auth` email and code, returns a signed session token valid 30 days
- `data` GET `scope=me` own record, `scope=shared`, admin `scope=all` or `scope=one&email=`
- `data` PUT saves own record; admin may save any record or `scope=shared`
