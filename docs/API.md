# OneSovereign Engine API: frontend guide

This service turns a mortgage case's uploaded documents into structured data using AI. The documents are the application, credit bureau report, T1/NOA, personal net worth statement, appraisal and contract of purchase and sale. The frontend:

1. creates a **case**,
2. uploads each **document type** to its own endpoint (in the order below),
3. lets the user review or fix the extracted rows with normal CRUD calls,
4. shows the **executive summary**.

At the end of this file there is a ready-to-paste **prompt for an AI coding assistant**.

---

## Basics

|                  |                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base URL         | `http://localhost:3000/api/v1` (set `PORT` / deploy URL per environment)                                                                                            |
| Health           | `GET /api/v1/health` → `{ "status": "ok" }`                                                                                                                         |
| JSON             | `Content-Type: application/json` for every non-upload request                                                                                                       |
| Uploads          | `multipart/form-data`, max **20 files**, **20 MB per file**, PDF / PNG / JPEG only                                                                                  |
| IDs              | UUID strings. A bad id → `400 invalid_id`                                                                                                                           |
| Money / decimals | Returned as **strings** (e.g. `"850000.00"`), because they are Postgres decimals. Parse with a decimal library or `Number()` for display. Send them as **numbers**. |
| Dates            | ISO strings (`"2026-03-31T00:00:00.000Z"`)                                                                                                                          |
| CORS             | Allowed origin comes from the server's `CORS_ORIGIN` env                                                                                                            |
| Request id       | Every response has an `X-Request-Id` header. Show it in error reports                                                                                               |

### Error shape (every error)

```json
{
  "error": {
    "code": "applicant_count_mismatch",
    "message": "Expected 2 applicants but found 1 in the documents."
  }
}
```

Show `message` to the user. Branch on `code`. Status meanings:

| Status | Meaning                                                                                                                                                                     | UI hint                                             |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 400    | Bad input (`invalid_body`, `invalid_id`, `no_files`, `unsupported_file`, `unreadable_file`, `upload_error`)                                                                 | Fix the form or the file                            |
| 404    | Not found (`case_not_found`, `application_not_found`, `financial_record_not_found`, `property_not_found`, `not_found`)                                                      |                                                     |
| 409    | Wrong order or already done (`applications_exist`, `no_applicants`, `no_properties`, `cps_not_used_for_refinance`, `financial_record_exists`, `applicant_already_combined`) | Tell the user which step to do first                |
| 413    | Too big (`too_many_pages`, `files_too_large`)                                                                                                                               | Ask for fewer or smaller files                      |
| 422    | The AI read the files but the result does not make sense (see each upload below)                                                                                            | Ask the user to check the files or fix data by hand |
| 503    | `ai_unavailable`: AI is not configured on the server                                                                                                                        |                                                     |
| 500    | `internal_error`: a bug. Show the request id                                                                                                                                |                                                     |

---

## Domain in 30 seconds

- **Case**: one mortgage file. It has a deal type:
  - `dealType`: `LAND` | `HOUSE` (default `LAND`)
  - `transactionType`: `PURCHASE` | `REFINANCE` (default `PURCHASE`)
  - `purchaseType`: `INDIVIDUAL` | `ASSIGNMENT` (default `INDIVIDUAL`)
  - `noOfApplicant`: how many **real applicants** (not spouses who are only named on the form).
  - **Always send `dealType` (and `purchaseType` for assignments) when creating a case.** A missing value silently becomes `LAND` / `INDIVIDUAL`.
- **Application**: one row per applicant (person). Holds `creditScore`, `annualIncome`, `taxYear`, `assignmentRole`.
- **Assignment**: an assignment deal, where the original buyer (**ASSIGNOR**) hands the purchase contract to a new buyer (**ASSIGNEE**). Both are applicants, and each gets `assignmentRole`. For non-assignment cases `assignmentRole` is `null`.
- **Financial record**: net worth from the PNW statement. `INDIVIDUAL` = one person's net worth. `COMBINED` = one statement for a primary applicant plus secondary applicants (e.g. a couple, or father and son). Combined records drive the summary's combined income.
- **Property**: one row per subject property: address, legal description, `valuation` (appraisal; text holding a plain dollar amount like `"850000"`, no `$` or commas, or `"TBC"` when unknown), `purchasePrice`, `depositGiven` (CPS).

---

## Typical flow (screens)

```
1. Create case                POST /extract/cases
2. Upload applications        POST /extract/applications      (application forms)
3. Upload credit bureau       POST /extract/credit-scores     (CB reports)
4. Upload T1 / NOA            POST /extract/annual-incomes
5. Upload PNW                 POST /extract/pnw
6. Upload appraisal           POST /extract/appraisal         (creates properties)
7. Upload CPS                 POST /extract/cps               (needs step 6; not for REFINANCE)
8. Review / fix               GET/PATCH applications, financial-records, properties, cases
9. Executive summary          GET /executive-summary/:caseId
```

Steps 3-5 need step 2 (else `409 no_applicants`). Step 7 needs step 6 (else `409 no_properties`). Steps 3-6 can run in any order among themselves. Each upload makes paid AI calls and can take **10-60 s**, so show a spinner and disable re-submit.

---

## Cases

### `POST /extract/cases`

```json
{
  "caseName": "Harman Sidhu",
  "noOfApplicant": 2,
  "dealType": "HOUSE",
  "transactionType": "PURCHASE",
  "purchaseType": "ASSIGNMENT"
}
```

Only `caseName` (string) and `noOfApplicant` (int ≥ 1) are required. Response `201`:

```json
{ "caseId": "01a27b44-4965-75f9-80ce-b2f33c15260a" }
```

### `GET /extract/cases`

Array of cases.

### `GET /extract/cases/:caseId`

```json
{
  "caseId": "…",
  "caseName": "Harman Sidhu",
  "noOfApplicant": 2,
  "dealType": "HOUSE",
  "transactionType": "PURCHASE",
  "purchaseType": "ASSIGNMENT",
  "completionDate": "2026-03-31T00:00:00.000Z",
  "serviceCost": null,
  "requestedLoanAmount": "640000.00",
  "aiCost": "0.041230"
}
```

`completionDate` is filled by the CPS upload. `aiCost` is the USD spent on AI for this case.

### `PATCH /extract/cases/:caseId`

Any of: `caseName`, `noOfApplicant`, `dealType`, `transactionType`, `purchaseType`, `completionDate` (ISO date), `serviceCost` (number ≥ 0), `requestedLoanAmount` (number ≥ 0). Returns the case.
Set `purchaseType` **before** uploading applications: it decides whether the AI reads assignor/assignee roles.

### `GET /extract/cases/:caseId/ai-cost`

`{ "caseId": "…", "aiCost": "0.041230" }`

### `DELETE /extract/cases/:caseId`

`204`. Deletes the case and everything under it.

---

## Document uploads

All uploads use the same pattern:

```
POST /api/v1/extract/<field>?case_id=<caseId>
Content-Type: multipart/form-data
<field>=<file>   (repeat for several files; "<field>[]" also works)
```

```js
const form = new FormData();
for (const file of files) form.append('applications', file);
const res = await fetch(`${BASE}/extract/applications?case_id=${caseId}`, {
  method: 'POST',
  body: form,
});
```

Common errors for every upload: `404 case_not_found`, `400 no_files`, `400 unsupported_file`, `400 unreadable_file`, `413 files_too_large` / `too_many_pages`, `503 ai_unavailable`.

### 1. `POST /extract/applications`: application forms → applicants

- Upload **only the mortgage application forms**.
- The AI lists applicants and co-applicants only. **A spouse or partner who is only named on the form (e.g. a "Spouse name" field) is ignored.**
- For `purchaseType: ASSIGNMENT` it also reads each applicant's role (`ASSIGNOR` / `ASSIGNEE`).
- Response `201`: array of applications:

```json
[
  {
    "applicationId": "…",
    "name": "Harman Sidhu",
    "creditScore": null,
    "annualIncome": null,
    "taxYear": null,
    "assignmentRole": "ASSIGNEE",
    "caseId": "…"
  }
]
```

| Error                          | When                                                           | UI                                          |
| ------------------------------ | -------------------------------------------------------------- | ------------------------------------------- |
| `409 applications_exist`       | Applicants already extracted                                   | Delete them first (DELETE each application) |
| `422 applicant_count_mismatch` | Found ≠ `noOfApplicant`                                        | Check `noOfApplicant`, or the files         |
| `422 assignment_roles_missing` | Assignment case without at least one assignor and one assignee | Check the files, or set `purchaseType`      |

### 2. `POST /extract/credit-scores`: credit bureau reports → `creditScore`

- Upload CB reports (Equifax, TransUnion). Names are matched to the case's applicants.
- `201` → the case's applications (with `creditScore`).
- Errors: `409 no_applicants`, `422 no_credit_score_found`, `422 applicant_not_found` (a report's name matches nobody), `422 applicant_ambiguous`, `422 duplicate_applicant`, `422 invalid_credit_score` (outside 300-900).

### 3. `POST /extract/annual-incomes`: T1 / NOA → `annualIncome`, `taxYear`

- `201` → `[{ "applicationId", "name", "annualIncome": "98000.00", "taxYear": 2024 }]`
- Errors: `409 no_applicants`, `422 no_income_found`, `422 invalid_annual_income`, `422 applicant_not_found` / `applicant_ambiguous`.

### 4. `POST /extract/pnw`: personal net worth statements → financial records

- **Replaces** the case's financial records. Decides `INDIVIDUAL` vs `COMBINED` and links secondary applicants.
- `201` → array of financial records (shape below).
- Errors: `409 no_applicants`, `422 no_net_worth_found`, `422 invalid_statement`, `422 applicant_not_found` / `applicant_ambiguous`.

### 5. `POST /extract/appraisal`: appraisal reports → properties

- **Replaces** the case's properties (address, legal description + PID, `valuation`, `"TBC"` when the report has none). Purchase price and deposit of a property with the same address are kept.
- `201` → array of properties.
- Errors: `422 no_address_found`.

### 6. `POST /extract/cps`: contract of purchase and sale → price, deposit, completion date

- Needs properties (`409 no_properties`). Not allowed on `transactionType: REFINANCE` (`409 cps_not_used_for_refinance`).
- Sets each property's `purchasePrice` and `depositGiven` (sum of deposits), and the case's `completionDate` (earliest).
- `201` → array of properties.
- Errors: `422 no_purchase_price_found`, `422 unknown_property`, `422 duplicate_property`, `422 invalid_deposit`, `422 invalid_completion_date`.

---

## Review / manual edit (CRUD)

All edits are plain JSON. Use them when the AI got something wrong.

### Applications

| Method | Path                                   | Body / notes                                                                                                                      |
| ------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/extract/applications?case_id=…`      | list                                                                                                                              |
| GET    | `/extract/applications/:applicationId` | one                                                                                                                               |
| PATCH  | `/extract/applications/:applicationId` | any of `name`, `annualIncome` (number), `taxYear` (int), `creditScore` (300-900), `assignmentRole` (`ASSIGNOR`/`ASSIGNEE`/`null`) |
| DELETE | `/extract/applications/:applicationId` | `204`                                                                                                                             |

### Financial records

Shape:

```json
{
  "financialRecordId": "…",
  "applicationId": "<primary>",
  "applicantName": "Harman Sidhu",
  "netWorthType": "COMBINED",
  "netWorth": "1250000.00",
  "secondaryApplicants": [{ "applicationId": "…", "name": "Gurpreet Sidhu" }]
}
```

| Method | Path                                   | Body / notes                                                                                                                                                                                                                  |
| ------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/extract/financial-records?case_id=…` | list                                                                                                                                                                                                                          |
| GET    | `/extract/financial-records/:id`       | one                                                                                                                                                                                                                           |
| POST   | `/extract/financial-records`           | `{ applicationId, netWorthType: "INDIVIDUAL"/"COMBINED", netWorth: number/null, secondaryApplicantIds?: uuid[] }`. Errors `409 financial_record_exists`, `409 applicant_already_combined`, `400 invalid_secondary_applicants` |
| PATCH  | `/extract/financial-records/:id`       | any of `netWorthType`, `netWorth`, `secondaryApplicantIds`                                                                                                                                                                    |
| DELETE | `/extract/financial-records/:id`       | `204`                                                                                                                                                                                                                         |

### Properties

Shape:

```json
{
  "propertyId": "…",
  "proposedAddress": "Unit 114 - 11786 River Road, Richmond, BC",
  "legalAddress": "Strata Lot 56 …, PID 012-345-678",
  "purchasePrice": "800000.00",
  "depositGiven": "40000.00",
  "valuation": "850000",
  "caseId": "…"
}
```

| Method | Path                              | Body / notes                                                                                                                                                                                            |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/extract/properties?case_id=…`   | list                                                                                                                                                                                                    |
| GET    | `/extract/properties/:propertyId` | one                                                                                                                                                                                                     |
| POST   | `/extract/properties`             | `{ caseId, proposedAddress, legalAddress?: string/null }`                                                                                                                                               |
| PATCH  | `/extract/properties/:propertyId` | any of `proposedAddress`, `legalAddress`, `purchasePrice`, `depositGiven` (numbers ≥ 0 or null), `valuation` (dollar amount as a number > 0, e.g. `900000`; stored as `"900000"`; null becomes `"TBC"`) |
| DELETE | `/extract/properties/:propertyId` | `204`                                                                                                                                                                                                   |

---

## Executive summary

### `GET /executive-summary/:caseId`

```json
{
  "case": { "...case fields including dealType / transactionType / purchaseType..." },
  "applicants": [
    {
      "applicationId": "…", "name": "Harman Sidhu",
      "creditScore": 742, "annualIncome": "98000.00", "taxYear": 2024,
      "role": "PRIMARY",
      "assignmentRole": "ASSIGNEE",
      "primaryApplicantId": null,
      "secondaryApplicants": [{ "applicationId": "…", "name": "Gurpreet Sidhu" }],
      "financialRecord": { "financialRecordId": "…", "netWorthType": "COMBINED", "netWorth": "1250000.00" },
      "combinedAnnualIncome": "171000.00"
    }
  ],
  "properties": [ { "...property fields..." } ]
}
```

- `role`: `PRIMARY` (has secondaries on a COMBINED record), `SECONDARY` (included in someone else's record), or `INDIVIDUAL`.
- `combinedAnnualIncome`: PRIMARY = own income + secondaries' incomes, INDIVIDUAL = own income, SECONDARY = `null` (counted in the primary's figure). Show combined figures only for PRIMARY/INDIVIDUAL rows.
- `assignmentRole`: show as a badge (Assignor / Assignee) on assignment cases. It does **not** change the combined math.

---

## Prompt for an AI coding assistant

Copy everything in the block below into your AI assistant (Claude, Cursor, Copilot…) together with this file.

```text
You are building the frontend for the OneSovereign Engine, a REST API that extracts mortgage-case data
from uploaded documents with AI. The full API reference is the attached docs/API.md. Follow it
exactly; do not invent endpoints or fields.

Key facts:
- Base URL from an env var (e.g. VITE_API_URL), default http://localhost:3000/api/v1.
- JSON everywhere except uploads, which are multipart/form-data with the files under a field named
  after the endpoint: applications, credit-scores, annual-incomes, pnw, appraisal, cps.
  Upload URL: POST /extract/<field>?case_id=<caseId>. Max 20 files, 20 MB each, PDF/PNG/JPEG only.
- Every error is { error: { code, message } }. Show `message`; branch on `code`; log the
  X-Request-Id response header with errors.
- Decimal money fields come back as strings ("850000.00"); send numbers. Format as CAD currency.
- Uploads call a paid AI and take 10-60 seconds: show progress, disable the button, never auto-retry.

Build:
1. Case list + "New case" form: caseName, noOfApplicant (real applicants only, not spouses),
   dealType (LAND/HOUSE, required in the UI), transactionType (PURCHASE/REFINANCE),
   purchaseType (INDIVIDUAL/ASSIGNMENT). POST /extract/cases.
2. Case page with a step-by-step upload checklist in this order: Applications → Credit bureau →
   T1/NOA → PNW → Appraisal → CPS. Disable steps whose prerequisites are missing
   (3-5 need applicants; CPS needs properties; hide CPS when transactionType is REFINANCE).
   Map 409/422 codes to friendly hints (see the error tables in the docs).
3. Review tabs with editable tables: Applicants (name, credit score, income, tax year,
   assignment role when purchaseType is ASSIGNMENT), Net worth (financial records with
   INDIVIDUAL/COMBINED and secondary applicants), Properties (address, legal, valuation,
   purchase price, deposit). Save with PATCH; allow delete.
4. Case settings: PATCH /extract/cases/:caseId (deal fields, completion date, service cost,
   requested loan amount). Show AI cost from GET /extract/cases/:caseId/ai-cost.
5. Executive summary page from GET /executive-summary/:caseId: case header with deal badges,
   applicant cards (credit score, income, role, assignment badge, net worth, combined income only
   for PRIMARY/INDIVIDUAL), property cards.

Use a typed API client (TypeScript types written from the shapes in the docs), one function per
endpoint, and a single error helper. Keep components simple and readable.
```

---

## Auth, borrower chat and intake review

### Auth

Send `Authorization: Bearer <token>` on every request except health and the register/login routes.
Tokens last 7 days. Missing or bad token → `401 unauthorized`. Wrong role → `403 forbidden`.

| Route                                                                                      | Who      | Result                                                                                |
| ------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------- |
| `POST /auth/borrower/register` `{ username, firstName, lastName, email, phone, password }` | public   | `201 { token, borrower }`. Errors: `409 email_taken`, `username_taken`, `phone_taken` |
| `POST /auth/borrower/login` `{ identifier, password }` (identifier = email or phone)       | public   | `{ token, borrower }`. Wrong data → `401 invalid_credentials`                         |
| `GET /auth/borrower/me`                                                                    | borrower | `borrower`                                                                            |
| `POST /auth/broker/login` `{ username, password }`                                         | public   | `{ token }`. Wrong data → `401 invalid_credentials`                                   |
| `GET /auth/broker/me`                                                                      | broker   | `{ brokerId, username }`                                                              |
| `POST /auth/broker/password` `{ currentPassword, newPassword }`                            | broker   | `204`                                                                                 |

The first broker is created at server start from `BROKER_USERNAME` / `BROKER_DEFAULT_PASSWORD`.
All `/extract/*`, `/executive-summary/*` and `/intakes/*` routes need the **broker** token.

### Borrower endpoints (borrower token)

- `GET /borrower/conversations` → `[{ conversationId, title, caseId, createdAt, updatedAt }]`, newest first.
- `GET /borrower/conversations/:conversationId` → summary plus `messages` and `lead`. `404 conversation_not_found`.
- `PUT /borrower/conversations/:conversationId` `{ title, messages[], lead | null }` → saves (creates or updates) and returns the summary.
- `DELETE /borrower/conversations/:conversationId` → `204`. The case stays.
- `POST /borrower/cases` `{ conversationId, caseName, transactionType?, dealType? }` → `201 { caseId, created: true }`,
  or `200 { caseId, created: false }` when the conversation already has a case. New cases have `status: "NEW"`.
- `PUT /borrower/cases/:caseId/intake` → send any of the intake facts (`null` = not known). Keys left out are not changed.
  `404 case_not_found`, `409 intake_locked` once the broker has decided.

### Intake endpoints (broker token)

An intake is what the chatbot extracted for a case, plus `borrower` and `case: { caseId, caseName, status }`.

- `GET /intakes?decision=PENDING|APPROVED|REJECTED` → list, newest first.
- `GET /intakes/:caseId` → one intake. `404 intake_not_found`.
- `POST /intakes/:caseId/reject` → decision `REJECTED`, case status `OLD`.
- `POST /intakes/:caseId/approve` → `{ intake, applied: string[] }`. Decision `APPROVED`, case status `PROCESSING`.
  Both return `409 intake_locked` if the intake was already decided.

### Case `status`

`NEW` (created by the chatbot) · `OLD` (default, or rejected) · `PROCESSING` (approved). Can also be changed with `PATCH /extract/cases/:caseId`.

### What approve fills

Only empty values are filled; null intake values are skipped.

- `case.transactionType` from the intake (always set), `case.dealType` (`LAND` if property type is land, else `HOUSE`).
- `case.requestedLoanAmount` (purchase only, if empty) = property value − down payment − additional funds, when above 0.
- An application named after `fullName` (or the borrower's name) when the case has none.
- A property from city + province when the case has none: purchase fills `purchasePrice` and `depositGiven`,
  refinance fills `valuation`. An existing property only gets its empty `purchasePrice`, `depositGiven`, or `valuation` (when `TBC`).
