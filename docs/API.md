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

| Status | Meaning                                                                                                                                                                                             | UI hint                                             |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 400    | Bad input (`invalid_body`, `invalid_id`, `no_files`, `unsupported_file`, `unreadable_file`, `upload_error`)                                                                                         | Fix the form or the file                            |
| 404    | Not found (`case_not_found`, `application_not_found`, `financial_record_not_found`, `property_not_found`, `not_found`)                                                                              |                                                     |
| 409    | Wrong order or already done (`applications_exist`, `no_applicants`, `no_properties`, `cps_not_used_for_refinance`, `financial_record_exists`, `applicant_already_combined`)                         | Tell the user which step to do first                |
| 413    | Too big (`too_many_pages`, `files_too_large`)                                                                                                                                                       | Ask for fewer or smaller files                      |
| 422    | The AI read the files but the result does not make sense (see each upload below), or OpenAI would not read them (`ai_request_rejected`, `ai_refused`)                                               | Ask the user to check the files or fix data by hand |
| 502    | The AI's answer could not be used (`ai_answer_incomplete`, `ai_answer_invalid`)                                                                                                                     | Offer to try again                                  |
| 503    | A service is not available: `ai_unavailable` (not configured), `ai_key_invalid`, `ai_quota_exceeded`, `ai_busy`, `ai_unreachable`, `ai_model_unavailable`, `storage_unavailable`, `file_not_loaded` | Show the message                                    |
| 500    | `internal_error`: a bug. Show the request id                                                                                                                                                        |                                                     |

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
10. Purpose and exit          POST /executive-summary/:caseId/deal-story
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

Only `caseName` (string) and `noOfApplicant` (int ≥ 1) are required. `isConstruction` (boolean, default `false`) is optional. Response `201`:

```json
{ "caseId": "01a27b44-4965-75f9-80ce-b2f33c15260a" }
```

### `GET /extract/cases`

Array of cases, newest first.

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

Any of: `caseName`, `noOfApplicant`, `dealType`, `transactionType`, `purchaseType`, `status`, `isConstruction`, and the fields below. Returns the case. Every field below can be set to `null`, except the two lists.

- Dates (ISO): `completionDate`, `subjectRemovalDate`.
- Money (number ≥ 0): `serviceCost` (costs to complete servicing), `requestedLoanAmount`, `equityInPlace`, `assignmentFee`, `constructionCost`.
- Percent (`0 < x ≤ 100`, 2 decimals, `65` = 65%): `targetLtv`, `landLtv`, `costLtv`.
- Text: `mortgageType`, `purpose`, `useOfFunds`, `exitStrategy`, `companyName`, `constructionTimeline`.
- Lists, replaced whole: `constructionBudget` `[{ item, cost }]`, `builderProjects` `[{ completed, type, address, value }]` (each value can be `null`).

Money comes back as strings; numbers inside the lists stay numbers.

`transactionType` + `isConstruction` give the **template**: `PURCHASE`, `REFINANCE`, `CONSTRUCTION` (construction purchase) or `CONSTRUCTION_REFINANCE`.

Set `purchaseType` **before** reading the files. On an `ASSIGNMENT` the roles come from the assignment agreement, read with the contract (`POST /extract/cps`); an application form gives a role only when it states one.

### `GET /extract/cases/:caseId/ai-cost`

`{ "caseId": "…", "aiCost": "0.041230" }`

### `DELETE /extract/cases/:caseId`

`204`. Deletes the case and everything under it, including its stored documents and pictures (the files are removed in the background, shortly after the `204`; signed consent records and their PDFs stay). `409 pipeline_running` while the documents are being read.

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

| Error                          | When                         | UI                                          |
| ------------------------------ | ---------------------------- | ------------------------------------------- |
| `409 applications_exist`       | Applicants already extracted | Delete them first (DELETE each application) |
| `422 applicant_count_mismatch` | Found ≠ `noOfApplicant`      | Check `noOfApplicant`, or the files         |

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

- **Replaces** the case's properties (address, legal description + PID, `valuation` = as-is value, `"TBC"` when the report has none).
- Also reads `asCompletedValue`, `asCompletedIncludesGst`, `landValue`, `appraiser`, `description`, `lotSize`, `livingSpace` (sq.ft), `yearBuilt`, `bedrooms`, `bathrooms`.
- A property with the same address keeps its price, deposit, rent, tenant, mortgages, and every detail the new report does not print (typed ones too).
- `201` → array of properties.
- Errors: `422 no_address_found`.

### 6. `POST /extract/cps`: contract of purchase and sale → price, deposit, completion date

- Needs properties (`409 no_properties`). Not allowed on `transactionType: REFINANCE` (`409 cps_not_used_for_refinance`).
- Sets each property's `purchasePrice` and `depositGiven` (sum of deposits), and the case's `completionDate` (earliest).
- `201` → array of properties.
- Also sets the case's `subjectRemovalDate`, and `companyName` when a company buys and the field is empty.
- On an `ASSIGNMENT` case, reads the assignment agreement among the files: each applicant named as an assignor gets `assignmentRole: ASSIGNOR`, else one named as an assignee gets `ASSIGNEE`. Only an empty role is filled; a role already set is kept. Re-reading the applications keeps a role too.
- Errors: `422 no_purchase_price_found`, `422 unknown_property`, `422 duplicate_property`, `422 invalid_deposit`, `422 invalid_completion_date`.

### 7. Documents that depend on the template

Same upload rules; the multipart field has the endpoint's name.

| Endpoint                            | Templates                         | Writes                                                                                     | Errors                                                               | Returns    |
| ----------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ---------- |
| `POST /extract/mortgage-statements` | REFINANCE, CONSTRUCTION_REFINANCE | each property's `existingMortgages` (`staysInPlace` kept for the same lender and position) | `409 no_properties`, `422 no_mortgage_found`, `422 unknown_property` | properties |
| `POST /extract/rent-schedule`       | PURCHASE, REFINANCE               | `monthlyRent` (total per property) and `tenant`                                            | `409 no_properties`, `422 no_rent_found`, `422 unknown_property`     | properties |
| `POST /extract/construction-budget` | both construction                 | `constructionBudget`, `constructionCost` (stated total, else `null`)                       | `422 no_construction_costs_found`                                    | case       |
| `POST /extract/builder-bio`         | both construction                 | `builderProjects`                                                                          | `422 no_projects_found`                                              | case       |

`POST /extract/applications` also reads `totalAssets` and `totalLiabilities` from pages with a text layer. It never fails because of them.

---

## Review / manual edit (CRUD)

All edits are plain JSON. Use them when the AI got something wrong.

### Applications

| Method | Path                                   | Body / notes                                                                                                                                                                              |
| ------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/extract/applications?case_id=…`      | list                                                                                                                                                                                      |
| GET    | `/extract/applications/:applicationId` | one                                                                                                                                                                                       |
| PATCH  | `/extract/applications/:applicationId` | any of `name`, `annualIncome` (number), `taxYear` (int), `creditScore` (300-900), `assignmentRole` (`ASSIGNOR`/`ASSIGNEE`/`null`), `totalAssets`, `totalLiabilities` (number ≥ 0 or null) |
| DELETE | `/extract/applications/:applicationId` | `204`                                                                                                                                                                                     |

`annualIncome`, `taxYear` and `creditScore` also accept `null`, which clears them.

On an `ASSIGNMENT` case with two or more applicants, a PATCH that would give every applicant the same `assignmentRole` answers `409 assignment_needs_both_sides`. Several applicants may share a role. `null` is always accepted, so to swap roles clear one first. Reading documents is not checked.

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

| Method | Path                              | Body / notes                                                                                                                                                                                                                                   |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/extract/properties?case_id=…`   | list                                                                                                                                                                                                                                           |
| GET    | `/extract/properties/:propertyId` | one                                                                                                                                                                                                                                            |
| POST   | `/extract/properties`             | `{ caseId, proposedAddress, legalAddress?: string/null }`                                                                                                                                                                                      |
| PATCH  | `/extract/properties/:propertyId` | any of `proposedAddress`, `legalAddress`, `purchasePrice`, `depositGiven` (numbers ≥ 0 or null), `valuation` (dollar amount as a number > 0, e.g. `900000`; stored as `"900000"`; null becomes `"TBC"`), and the fields listed under the table |
| DELETE | `/extract/properties/:propertyId` | `204`                                                                                                                                                                                                                                          |

PATCH also takes, each nullable: `asCompletedValue`, `landValue`, `monthlyRent` (money), `asCompletedIncludesGst` (boolean), `appraiser`, `tenant`, `description` (text), `lotSize`, `livingSpace` (sq.ft), `yearBuilt`, `bedrooms` (whole numbers), `bathrooms`.
`existingMortgages` is replaced whole: `[{ position: "FIRST"/"SECOND"/"OTHER", lender: string/null, balance: number/null, staysInPlace: boolean/null }]`.
`valuation` is always the as-is value; put an as-completed value in `asCompletedValue`.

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
  "properties": [ { "...property fields...": "", "loanAmount": null, "age": 26, "yearlyRent": "36000", "asCompletedExGst": null } ],
  "template": "PURCHASE",
  "figures": {
    "loanAmount": "747500", "loanSource": "TARGET_LTV",
    "ltvOfPurchase": "0.65", "ltvOfValue": "0.6229", "valueBasis": "APPRAISED",
    "combinedPurchasePrice": "1150000", "combinedAppraised": "1200000",
    "combinedAsCompleted": null, "combinedLandValue": null,
    "totalConstructionCosts": null, "stayingMortgages": "0",
    "combinedAnnualIncome": "171000", "combinedMonthlyRent": null, "combinedYearlyRent": null,
    "missing": []
  }
}
```

- `role`: `PRIMARY` (has secondaries on a COMBINED record), `SECONDARY` (included in someone else's record), or `INDIVIDUAL`.
- `combinedAnnualIncome`: PRIMARY = own income + secondaries' incomes, INDIVIDUAL = own income, SECONDARY = `null` (counted in the primary's figure). Show combined figures only for PRIMARY/INDIVIDUAL rows.
- Each applicant also has `netWorth` and `netWorthSource` (`PNW`, `APPLICATION` or `null`). Without a PNW record it is `totalAssets − totalLiabilities`; secondaries on a combined PNW get `null`.
- `figures`: money and ratios are strings or `null`; `0.6694` = 66.94%. `loanSource` is `TARGET_LTV`, `LAND_AND_COST`, `ENTERED` (the stored `requestedLoanAmount`) or `null`. `missing` lists what would complete the loan and LTV, in plain words.
- Loan: PURCHASE = purchase price × target LTV. REFINANCE = per property (appraised × target LTV − staying mortgages, at least 0), added up. Construction = land value × land LTV + construction costs × cost LTV when both are set, else as-completed value × target LTV.
- LTV = (loan + staying mortgages) / value. Construction templates use the as-completed value, without GST when the value includes it.
- A combined value is `null` when any property lacks it. Rent and income add up what is known, each applicant once (assignors included).
- `properties[].age` is 0 on construction templates; `loanAmount` is filled for REFINANCE with a target LTV.
- `assignmentRole`: show as a badge (Assignor / Assignee) on assignment cases. It does **not** change the combined math.

### `POST /executive-summary/:caseId/deal-story`

No body. Writes the blank ones of `purpose`, `useOfFunds` and `exitStrategy` with AI, from the stored case, the chat answers and the application, purchase contract and appraisal documents (first 20 pages of each). Text that exists is never overwritten. It waits for the AI (**10-60 s**).

`200`:

```json
{ "case": { "...case fields..." }, "brokerNotes": ["Credit left out of the text: Alex Roe (584). Disclose it to the lender."] }
```

`brokerNotes` are for the broker only: show them, don't put them in the summary.

Errors: `404 case_not_found`, `409 no_properties`, `409 pipeline_running`, `409 story_exists` (all three filled), `422 story_empty` (nothing to write from), `503 ai_unavailable`, and the usual AI errors.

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
  after the endpoint: applications, credit-scores, annual-incomes, pnw, appraisal, cps,
  mortgage-statements, rent-schedule, construction-budget, builder-bio.
  Upload URL: POST /extract/<field>?case_id=<caseId>. Max 20 files, 20 MB each, PDF/PNG/JPEG only.
- Every error is { error: { code, message } }. Show `message`; branch on `code`; log the
  X-Request-Id response header with errors.
- Decimal money fields come back as strings ("850000.00"); send numbers. Format as CAD currency.
- Uploads call a paid AI and take 10-60 seconds: show progress, disable the button, never auto-retry.

Build:
1. Case list + "New case" form: caseName, noOfApplicant (real applicants only, not spouses),
   dealType (LAND/HOUSE, required in the UI), transactionType (PURCHASE/REFINANCE),
   purchaseType (INDIVIDUAL/ASSIGNMENT), isConstruction. POST /extract/cases.
   transactionType + isConstruction give the template, which decides the documents and the summary.
2. Case page with a step-by-step upload checklist in this order: Applications → Credit bureau →
   T1/NOA → PNW → Appraisal → CPS. Disable steps whose prerequisites are missing
   (3-5 need applicants; CPS needs properties; hide CPS when transactionType is REFINANCE).
   Map 409/422 codes to friendly hints (see the error tables in the docs).
   Show mortgage statements, rent schedule, construction budget and builder bio only for the
   templates listed in the docs.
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
All `/extract/*`, `/executive-summary/*`, `/intakes/*` and `/email-changes/*` routes need the **broker** token.

The `borrower` in the auth, intake and email change answers is `{ borrowerId, username, firstName, lastName, email, notificationEmail,
phone, createdAt }`. `email` is the login email. `notificationEmail` is where emails really go: the login email until a
broker accepts an email change.

### Borrower endpoints (borrower token)

- `GET /borrower/conversations` → `[{ conversationId, title, createdAt, updatedAt }]`, newest first.
- `GET /borrower/conversations/:conversationId` → summary plus `messages` and `lead`. `404 conversation_not_found`.
- `PUT /borrower/conversations/:conversationId` `{ title, messages[], lead | null }` → saves (creates or updates) and returns the summary.
- `DELETE /borrower/conversations/:conversationId` → `204`. Its request (and case) stays.
- `POST /borrower/intakes` `{ conversationId, caseName }` → `201 { intakeId, created: true }`,
  or `200 { intakeId, created: false }` when the conversation already has a request. **No case is made here**:
  `caseName` is kept for the case a broker's approval makes.
- `PUT /borrower/intakes/:intakeId` → send any of the intake facts (`null` = not known). Keys left out are not changed.
  `404 intake_not_found`, `409 intake_locked` once the broker has decided.
- `POST /borrower/email-changes` `{ newEmail }` (trimmed and lowercased, at most 254 characters) →
  `201 { emailChangeId, oldEmail, newEmail, decision, created: true }`. Asks the broker to send emails to another address;
  nothing changes until they accept, the sign-in email never changes, and no case is made. The same address already
  waiting → `200` with `created: false`. A different address replaces the waiting request with a new one.
  `409 email_unchanged` when emails already go there, `400 invalid_body` for a bad address.

### Email change endpoints (broker token)

`EmailChange`: `{ emailChangeId, borrowerId, oldEmail, newEmail, decision: 'PENDING' | 'APPROVED' | 'REJECTED', decidedAt, createdAt, borrower }`
(`decidedAt` is null while pending).

- `GET /email-changes?decision=PENDING|APPROVED|REJECTED` → `EmailChange[]`, newest first.
- `POST /email-changes/:emailChangeId/accept` → `{ emailChange, emails: [{ intakeId, caseName, sentTo, error }] }`. The
  borrower's `notificationEmail` changes, and the consent link is emailed to it for every approved request whose case is
  `OPEN`, one entry in `emails` each (`error` null = sent). A failed send does not undo the change; send it again with
  `POST /intakes/:intakeId/email`.
- `POST /email-changes/:emailChangeId/reject` → `EmailChange`. Nothing else changes.

Both answer `404 email_change_not_found` (also for a request that was replaced) or `409 email_change_locked` once decided.

### Intake endpoints (broker token)

An intake is a borrower's request: what the chatbot extracted, with `intakeId`, `caseName`, `borrower`, and
`caseId` / `case: { caseId, caseName, status }`. Both are `null` until the request is approved, and stay `null` if it is rejected.

- `GET /intakes?decision=PENDING|APPROVED|REJECTED` → list, newest first.
- `GET /intakes/:intakeId` → one intake. `404 intake_not_found`.
- `POST /intakes/:intakeId/reject` → decision `REJECTED`. No case is made.
- `POST /intakes/:intakeId/approve` → `{ intake, applied: string[], emailError }`. Decision `APPROVED`, and the case is made
  (status `OPEN`), its id in `intake.caseId`. The borrower is then emailed the consent link, as `POST .../email` does, and
  `intake` holds the saved send. A failed send (or email not set up) does not undo the approval: `emailError` is a short
  message and nothing is recorded as sent, else it is null. Rejecting sends nothing. Both return `409 intake_locked` if
  the intake was already decided.
- `POST /intakes/:intakeId/email` → `{ sentTo, sentAt, sentCount, link, emailId }`. Emails the borrower the link to sign
  the consent and upload documents, at their `notificationEmail`. Approving sends it once; this sends it again. Each send is saved on the intake:
  `consentEmailedAt` and `consentEmailedTo` (the last send) and `consentEmailCount` (`0` = never emailed), which list
  and detail both return. `409 no_case` before approval or after a rejection, `503 email_unavailable` without
  `RESEND_API_KEY` / `EMAIL_FROM`, `502 email_not_sent` when Resend refuses it. A failed send is not saved.

### Case `status`

`OPEN` (default: still being worked on) · `CLOSED` (the broker is done with it). Every case starts `OPEN`, whether made by
the broker or by approving a request. Close or reopen it with `PATCH /extract/cases/:caseId` `{ status }`.

### What approve makes

A new case named `caseName`, for the borrower, with one applicant. Null intake values are skipped.

- `case.transactionType` from the intake, `case.dealType` (`LAND` if property type is land, else `HOUSE`).
- `case.requestedLoanAmount` (purchase only) = property value − down payment − additional funds, when above 0.
- An application named after `fullName` (or the borrower's name).
- A property from city + province, when the city is known: purchase fills `purchasePrice` and `depositGiven`,
  refinance fills `valuation`.

---

## Documents, consent, pipeline and notifications

`DocumentType`: `APPLICATION | CREDIT_BUREAU | ANNUAL_INCOME | NET_WORTH | APPRAISAL | PURCHASE_CONTRACT | MORTGAGE_STATEMENT | RENT_SCHEDULE | CONSTRUCTION_BUDGET | BUILDER_BIO | CONSENT | OTHER`.
Offered per template: `PURCHASE_CONTRACT` only on a purchase; `MORTGAGE_STATEMENT` on refinances; `RENT_SCHEDULE` on PURCHASE and REFINANCE; `CONSTRUCTION_BUDGET` and `BUILDER_BIO` on construction. The new types are optional in the default request list.
`CaseDocument`: `{ documentId, caseId, type, filename, mimeType, sizeBytes, uploadedBy: 'BORROWER' | 'BROKER', uploadedAt, customRequestId: string | null }`.

`CustomRequest`: `{ id, label, required }`, an upload field the broker named for one case. Its files have type `OTHER`
(never read by AI) and `customRequestId` set to the field.
`requests` always contains `OTHER` (added as optional when the saved list lacks it).

### Upload (both roles)

1. `POST .../documents` `{ type, filename, mimeType, sizeBytes, customRequestId? }` → `201 { documentId, uploadUrl }`.
   `customRequestId` only with type `OTHER`, and it must be a field of this case (broker: `400 unknown_custom_request`;
   borrower: `403 type_not_requested`).
2. `PUT uploadUrl` with the raw file and `Content-Type: <mimeType>` (goes straight to storage, no auth header). The URL lives 10 minutes.
3. `POST .../documents/:documentId/complete` → `200 CaseDocument` (safe to repeat)

PDF, PNG or JPEG, at most 20 MB and 20 per type (each custom field has its own 20). Errors: `404 document_not_found`, `400 unsupported_file`, `413 file_too_large`, `409 too_many_documents`, `409 upload_missing`, `503 storage_unavailable`.

### Borrower token, under `/borrower/cases/:caseId`

- `GET /documents` → `{ caseId, caseName, consentUploaded, consent, requests: [{ type, required }], customRequests: CustomRequest[], documents }` (`customRequests` oldest first). Without consent, `requests`, `customRequests` and `documents` are empty.
- `POST /documents`, `POST /documents/:documentId/complete`

Errors in this order: `404 case_not_found`, `403 not_approved`, then for anything but the consent form `403 consent_required`, `403 type_not_requested`.

### Consent (borrower token, under `/borrower/cases/:caseId`)

The borrower signs on the page: they tick each statement, type their name, draw or type a signature, and enter a code emailed
to their `notificationEmail`. The server makes the signed PDF (saved as the case's `CONSENT` document), keeps a signing record that is
never changed or deleted, and sends two emails to their `notificationEmail`: the signed copy with the PDF, then the documents to upload (the same list as
`GET /documents`, custom fields included, required first) with a link to `BORROWER_APP_URL/cases/:caseId/documents`, so they can come back and upload.
Either email failing stops neither the other nor the signing; only the signed copy is recorded in `copies`. Signing needs email set up (`RESEND_API_KEY`, `EMAIL_FROM`).

- `GET /consent` → `{ caseId, caseName, form, accountName, accountEmail, codeEmail, code, signed, uploaded }`.
  `accountEmail`: the login email. `codeEmail`: where the code, the signed copy and the list of documents are sent.
  `code`: `{ sentTo, sentAt, expiresAt, resendAt }` for a code already emailed that still works, else null.
  `form`: `{ version, title, intro, statements: [{ id, title, text }], electronicSignature: { id, title, text }, notes, sha256 }`.
  `signed`: `{ consentId, formVersion, signerName, signatureMethod, signedAt, timeZone, recordSha256, copy }` or null.
  `copy`: `{ sentTo, sentAt }`, the last time the signed PDF was emailed to the borrower, or null if it never was.
  `uploaded`: a `CaseDocument` when the consent was uploaded as a file before signing on the page existed, else null.
- `POST /consent/code` → `201` `{ sentTo, sentAt, expiresAt, resendAt }`. Emails a six-digit code to `codeEmail`; it
  works once, for 10 minutes, and stops after 5 wrong tries. `429 code_too_soon` within a minute of the last code,
  `429 too_many_codes` after 5 in an hour, `409 consent_already_signed`, `503 email_unavailable`, `502 email_not_sent`.
- `POST /consent` `{ formVersion, formSha256, accepted: [statementId], signerName, signatureMethod: 'DRAWN' | 'TYPED', signature, code, timeZone? }`
  → `201` the `signed` object above. `copy` is null when the email of the copy failed; the signature still stands. `signature` is a PNG as base64 (a `data:image/png;base64,` prefix is allowed), at most 300 KB.
  `accepted` must hold every statement id and the electronic signature id. `signerName` must start with the account's first
  name and end with its last name (case, accents and punctuation ignored). Send the browser's IP and user agent in
  `X-Client-Ip` and `X-Client-User-Agent`; without them the caller's own are recorded.
  Errors after the guards above: `409 consent_already_signed`, `409 form_outdated` (reload the form), `400 statements_not_accepted`,
  `400 name_mismatch`, `400 invalid_signature`, `400 code_required` (no code sent, or it was used), `400 code_expired`,
  `400 code_wrong` (the message says how many tries are left), `429 code_locked`, `503 storage_unavailable`.
- `GET /consent/pdf` → `{ url }` to the signed PDF, valid 10 minutes. `404 consent_not_signed` before signing.

### Broker token, under `/cases/:caseId`

- `GET /documents` → `{ caseId, borrower, decision, consent, requests, requestsSaved, customRequests, documents, steps, running }`.
  `customRequests`: `CustomRequest[]`, oldest first.
  `borrower` here is only `{ firstName, lastName, email, notificationEmail }` or null: `email` is the login email,
  `notificationEmail` is where emails go.
  `steps`: `[{ type, status: 'RUNNING' | 'DONE' | 'FAILED' | null, error, errorCode, finishedAt, needsRun }]`.
  `error` and `errorCode` are null unless `status` is `FAILED` (`errorCode` is also null on failures saved before it existed). `error` is one sentence saying what happened; choose any fix advice by `errorCode`:
  - AI service: `ai_key_invalid`, `ai_quota_exceeded`, `ai_busy`, `ai_unreachable`, `ai_model_unavailable`
  - AI reading the document: `ai_request_rejected`, `ai_refused`, `ai_answer_incomplete`, `ai_answer_invalid`
  - Server: `file_not_loaded`, `server_restarted`, `unexpected_error`
  - Anything else is the code of the same error on the `/extract` routes (`applicant_count_mismatch`, `no_income_found`, `applicant_not_found`, ...).
- `PUT /document-requests` `{ requests: [{ type, required }], customRequests?: [{ id?, label, required }] }` → the saved `requests` list (no duplicates).
  `customRequests`: with `id` = update that field, without = new field, existing fields not listed = deleted (their files
  stay as plain `OTHER`). Left out = unchanged. At most 20; `label` is trimmed, 1-80 characters, unique ignoring case
  (`400 invalid_body`). An `id` that is not a field of this case: `400 unknown_custom_request`, nothing changes. Read the
  new ids from `GET /documents`. `requests` never has `CONSENT`, `CREDIT_BUREAU` or
  `APPRAISAL`: the broker gets the credit report (with the signed consent) and the appraisal and uploads them, so the borrower is
  not asked for them.
- `POST /documents`, `POST /documents/:documentId/complete`
- `PATCH /documents/:documentId` `{ type }` → moves it, out of its custom field too (`customRequestId` becomes null). `DELETE /documents/:documentId` → `204`.
  `400 consent_locked` when the consent category is involved (deleting a consent is allowed; its signing record stays), `409 pipeline_running` while reading.
- `GET /documents/:documentId/preview` → `{ url, mimeType, filename }`, valid 10 minutes.
- `GET /consent` → `{ caseId, records }`, newest first, every signature ever made on the case (also after its document or the
  case was deleted). Each record has the full signing record (`signerName`, `accountName`, `accountEmail`, `accountPhone`,
  `signedAt`, `ipAddress`, `userAgent`, `timeZone`, `formVersion`, `acceptedStatements`, the fingerprints, `documentId`) and is
  checked again on every call: `checks: { form, signature, record, pdf, seal }` and `verified` (all true). `pdf` is null when
  storage could not be read. A false check means the stored record, signature or PDF changed after signing; only `seal`
  false usually means `CONSENT_SEAL_KEY` changed since. `emailCheck`: `{ sentTo, sentAt, messageId }` of the code entered to
  sign, or null for signatures made before codes. `copies`: `[{ sentTo, sentAt, messageId, error }]`, each email of the signed
  PDF to the borrower, oldest first (`messageId` null and `error` set when it failed).
- `POST /pipeline` `{ mode: 'pending' | 'all' | 'one', type? }` → `202 { running: true }`. Poll `GET /documents` until `running` is false.
  Errors: `409 pipeline_running`, `409 nothing_to_run`, `400 type_not_extractable`.
  A run that reads the appraisal also adds its pictures to the summary (see below; the notification says "N pictures added to the summary."; a failure here changes nothing else), and writes the blank purpose, use of funds and exit strategy, and says so in its notification.

### Summary pictures (broker token, under `/cases/:caseId`)

The pictures of the executive summary. They are found in the appraisal or uploaded by the broker.
`Picture = { pictureId, source: 'APPRAISAL' | 'BROKER', caption: string | null, position: number | null, url }`.
`position` is the order on the summary, from 1; null = not on the summary. `url` is a signed link, valid 10 minutes.

Every success answer is `{ pictures: Picture[] }`, the full current list: the shown ones by position, then the rest oldest first.

| Method | Path                   | Body / notes                                                                                                                                                                                                                    |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/pictures`            | the list. Empty when storage is not configured                                                                                                                                                                                  |
| POST   | `/pictures`            | multipart, field `pictures`, 1-10 PNG or JPEG files of at most 20 MB each. `201`. Stored as JPEG, at most 2000 pixels on the longest side, upright. New ones go last on the summary; when 12 are shown they get `position` null |
| PUT    | `/pictures/order`      | `{ pictureIds }`: exactly these are shown, in this order; all others get `position` null. At most 12, no duplicates                                                                                                             |
| PATCH  | `/pictures/:pictureId` | `{ caption }`: a string of at most 200 characters or null; blank = null                                                                                                                                                         |
| DELETE | `/pictures/:pictureId` | uploaded (`BROKER`) pictures only                                                                                                                                                                                               |
| POST   | `/pictures/extract`    | reads the uploaded appraisals again. Can take up to a minute                                                                                                                                                                    |

Reading the appraisal again never changes a picture that is already saved, or an uploaded one. New pictures are added
after the shown ones, up to 12. Appraisal pictures that are no longer in the appraisal are deleted, unless a file or
page could not be read.

Errors: `404 case_not_found`, `404 picture_not_found`, `400 invalid_body`, `400 unsupported_file`, `400 no_files`,
`400 upload_error` (more than 10 files or another field name), `413 file_too_large`, `409 too_many_pictures` (more than
40 uploaded pictures on a case), `409 picture_from_appraisal`, `409 no_appraisal`, `409 pipeline_running`,
`503 storage_unavailable`, `503 file_not_loaded`, `503 ai_unavailable`, and the usual AI errors.

### Notifications (broker token)

- `GET /notifications` → `{ unread, items: [{ notificationId, caseId, caseName, kind, message, readAt, createdAt }] }` (newest 30).
  `kind`: `CONSENT_UPLOADED | DOCUMENT_UPLOADED | REQUIRED_DOCUMENTS_READY | PIPELINE_FINISHED | EMAIL_CHANGE_REQUESTED`.
  `caseId` and `caseName` are null for `EMAIL_CHANGE_REQUESTED`, which is not about a case.
- `POST /notifications/read` → `204` (marks all read).
