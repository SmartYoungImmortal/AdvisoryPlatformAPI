# Advisory Platform — API Specification

**Status: SAMPLE.** Authentication, own-user profiles, and the Advisors module are specified. This
document establishes the format for the remaining modules; do not treat the list at the bottom as
done.

Data model: [`ER.mermaid`](./ER.mermaid) · rationale: [`ER.README.md`](./ER.README.md)
Implementation conventions: [`../AGENTS.md`](../AGENTS.md) · delivery baseline:
[`SPRINT-PLAN.md`](./SPRINT-PLAN.md)

---

## 1. Conventions

**Base paths.** `/api/auth/*` belongs to better-auth. Everything else is `/api/v1/*`.

**Every non-auth response has the same envelope.** API consumers read successful payloads from
`data`; list payloads use `data.items` rather than a bare array.

```jsonc
// success
{ "statusCode": 200, "message": "Success", "data": { ... } }

// paginated — data.items, never a bare array
{ "statusCode": 200, "message": "Success",
  "data": { "items": [...], "total": 128, "page": 1, "limit": 20, "totalPages": 7 } }

// cursor-paginated feed - pass nextCursor back unchanged to continue
{ "statusCode": 200, "message": "Success",
  "data": { "items": [...], "limit": 20, "nextCursor": "opaque", "hasMore": true } }

// failure
{ "statusCode": 409, "message": "Timeslot already booked", "data": null }

// validation failure
{ "statusCode": 400, "message": "Validation failed", "data": null,
  "errors": [ { "property": "priceSatang", "message": "priceSatang must not be less than 0" } ] }
```

**Auth.** Session cookie issued by better-auth. Every route requires a session **except** those
marked `Public`. Auth is opt-out, so a forgotten decorator fails closed.

**Money** is always an integer in satang. **Timestamps** are ISO 8601 with offset.
**IDs** are uuid v4.

**Delete responses.** A successful `DELETE` returns an allowlisted representation of the deleted
resource in `data`. Repositories may use Postgres `RETURNING`, but controllers never expose the raw
row; the service maps it through the same audience-appropriate response DTO rule as other routes.

**Common errors, when applicable:**

| Code | When                                                               |
| ---- | ------------------------------------------------------------------ |
| 401  | No session, or expired                                             |
| 403  | Session valid, role or ownership insufficient                      |
| 400  | Request validation fails, including an invalid UUID path parameter |
| 429  | Rate limit                                                         |
| 500  | Unhandled                                                          |

---

## 2. Authentication API

Authentication is served directly by Better Auth under `/api/auth/*`. These endpoints intentionally
return Better Auth's response bodies, cookies, and error shapes rather than the Nest response
envelope used by `/api/v1/*`.

Email sign-in pauses for 15 minutes after five failed credentials checks within a rolling
15-minute window. The fifth failure and attempts during the pause return `429` with
`code: "LOGIN_LOCKED"` and `retryAfterSeconds`. This is keyed by normalized email across clients,
including unknown addresses, and persisted in expiring private auth records. Successful attempts
do not remove earlier failures from the rolling window. Password-reset requests remain available.
The auth provider's separate per-IP request throttle remains enabled in production.

All browser requests must use credentials so the HttpOnly session cookie is stored and returned.
`status` and `avatarKey` are server-owned fields and are rejected as signup input.

| Endpoint                       | Purpose                                  | Required JSON body                                  | Success                                                  |
| ------------------------------ | ---------------------------------------- | --------------------------------------------------- | -------------------------------------------------------- |
| `POST /api/auth/sign-up/email` | Create an Advisee account and session    | `name`, `fullName`, `email`, `password`, `timezone` | `200`; returns `user` and sets the session cookie        |
| `POST /api/auth/sign-in/email` | Create a session for an existing account | `email`, `password`                                 | `200`; returns `user` and sets the session cookie        |
| `GET /api/auth/get-session`    | Read the current session                 | none                                                | `200`; returns `{ session, user }` or `null`             |
| `POST /api/auth/sign-out`      | End the current session                  | none                                                | `200`; returns `{ success: true }` and clears the cookie |
| `POST /api/auth/change-email`  | Request an email change                  | `newEmail`, optional `callbackURL`                  | `200`; returns Better Auth status; change is pending verification |
| `POST /api/auth/change-password` | Change the signed-in user's password   | `currentPassword`, `newPassword`, optional `revokeOtherSessions` | `200`; verifies current password |

`name` maps to the platform display name. `fullName` is the legal name and must never be included in
public advisor responses. A newly registered user is always an Advisee; Advisor access is gained
only through `POST /api/v1/advisors/me`.

Signup sends an email verification link automatically. The link expires after one hour. Use
Better Auth's `/api/auth/send-verification-email` endpoint to resend it. Password reset requests use
`/api/auth/request-password-reset`; reset links also expire after one hour. Locally, messages are
captured by Mailpit at `http://localhost:8025`. Production requires SMTP host, sender, username and
password configuration.

Email changes require a fresh signed-in session and verification. A verified account first receives
a confirmation link at its current email address; opening it sends a verification link to the new
address. The account email changes only after the new address is verified. Duplicate addresses are
handled with Better Auth's non-enumerating response: the request does not change the account or
send a confirmation message, and the response does not disclose whether the address is registered.
The confirmation and verification links expire after one hour. Email-change requests accept
`callbackURL` for the browser page to show after each link is opened.

Password changes use Better Auth's `/api/auth/change-password`. The user must provide the current
password; a wrong current password returns a `400` Better Auth error. Set `revokeOtherSessions: true`
to revoke other sessions while retaining a refreshed session for the current browser.

### Signup — copy this body

`POST /api/auth/sign-up/email`

```json
{
  "name": "Somchai P.",
  "fullName": "Somchai Prasert",
  "email": "somchai@example.com",
  "password": "use-a-long-unique-password",
  "timezone": "Asia/Bangkok"
}
```

`name`, `fullName`, `email`, `password`, and `timezone` are all required. Do **not** send `status`,
`avatarKey`, `id`, or a role: the server creates an `ACTIVE` Advisee account. On success, Better
Auth returns a raw body containing `user` and sets the HttpOnly session cookie.

```bash
curl -i -X POST http://localhost:3000/api/auth/sign-up/email \
  -H "Content-Type: application/json" \
  -d '{"name":"Somchai P.","fullName":"Somchai Prasert","email":"somchai@example.com","password":"use-a-long-unique-password","timezone":"Asia/Bangkok"}'
```

### Sign in — copy this body

`POST /api/auth/sign-in/email`

```json
{
  "email": "somchai@example.com",
  "password": "use-a-long-unique-password"
}
```

Optional: `rememberMe` (`true` by default) and `callbackURL`. Sign-in sets the session cookie.

```bash
curl -i -c cookies.txt -X POST http://localhost:3000/api/auth/sign-in/email \
  -H "Content-Type: application/json" \
  -d '{"email":"somchai@example.com","password":"use-a-long-unique-password"}'
```

### Use the session cookie

There is no request body for `GET /api/auth/get-session`, `POST /api/auth/sign-out`, or protected
`/api/v1/*` requests. Send the cookie received from signup/sign-in.

```bash
# Current user session
curl -b cookies.txt http://localhost:3000/api/auth/get-session

# Upgrade an Advisee to Advisor — this is a normal Nest API and uses the response envelope
curl -b cookies.txt -X POST http://localhost:3000/api/v1/advisors/me \
  -H "Content-Type: application/json" \
  -d '{"headline":"Operations advisor","bio":"Helping teams improve."}'

# End the session
curl -b cookies.txt -X POST http://localhost:3000/api/auth/sign-out
```

For browser clients, use `credentials: 'include'` with `fetch`, or `withCredentials: true` with
Axios; otherwise the browser discards or withholds the session cookie.

### Testing the API

Use Postman (or curl) for the complete auth flow: sign in and let its cookie jar retain
`better-auth.session_token`, then call protected `/api/v1/*` routes in the same client. Swagger
documents those routes and can execute them only after the browser already holds a valid session
cookie for `localhost:3000`. It deliberately has no **Authorize** value field: a browser cannot
safely paste an HttpOnly cookie into Swagger's JavaScript request.

## 3. Roles

| Role      | Who                                                 | How you get it                                                          |
| --------- | --------------------------------------------------- | ----------------------------------------------------------------------- |
| `Guest`   | no session                                          | default                                                                 |
| `Advisee` | any signed-up user                                  | **default on signup**                                                   |
| `Advisor` | advisee whose advisor application an admin approved | applies (`POST /advisors/me`), uploads an ID card; an admin verifies it |
| `Admin`   | platform staff                                      | seeded, never self-service                                              |

An Advisor **is** an Advisee — the roles stack. An advisor can book other advisors.

**Applying is not becoming.** `POST /advisors/me` opens an application; the account stays an
Advisee until an admin approves its identity (`POST /admin/identity-verifications/:id/approve`),
which writes `VERIFIED` and `user.role = 'advisor'` in one transaction. Until then the Advisor
workspace (availability, own services, own bookings, payouts) answers `403`, and nothing the
applicant owns appears in discovery or can be booked.

---

## 4. Field-level access rules

These bind every endpoint. They are enforced by **choosing a different response DTO per audience**,
never by conditional fields inside one DTO — a conditional field is how data leaks.

| Field                               | Guest | Advisee     | Advisor (own)             | Admin              |
| ----------------------------------- | ----- | ----------- | ------------------------- | ------------------ |
| `displayName`, `avatarKey`          | ✅    | ✅          | ✅                        | ✅                 |
| `fullName` (legal name)             | ❌    | own only    | own only                  | ✅                 |
| `email`                             | ❌    | own only    | own only                  | ✅                 |
| `nationalId`                        | ❌    | ❌          | ❌ **not even their own** | ❌ _see below_     |
| identity verification _status_      | ✅    | ✅          | ✅                        | ✅                 |
| identity _document_                 | ❌    | ❌          | own only                  | ✅                 |
| skill claim                         | ✅    | ✅          | ✅                        | ✅                 |
| skill proof _document/status_       | ❌    | ❌          | own only                  | ✅                 |
| `penaltyPoints`, off-platform flags | ❌    | ❌          | ❌                        | ✅                 |
| invoice gross                       | ❌    | own only    | own bookings              | ✅                 |
| invoice `platformFeeSatang`, net    | ❌    | ❌          | own bookings              | ✅                 |
| payout account                      | ❌    | ❌          | own only                  | ✅                 |
| screening answers                   | ❌    | own only    | own service only          | ✅                 |
| chat messages / files               | ❌    | member only | member only               | flagged cases only |

**`nationalId` is never returned by any endpoint, to anybody.** It is write-only. An admin
reviewing an identity sees the uploaded document image and a masked form (`x-xxxx-xxxxx-xx-1`), not
the stored value. It exists to be matched and to prevent duplicate accounts, not to be read.

**An advisee never sees another advisee.** There is no endpoint that returns one.

---

## 5. Access matrix — all resources

Written now so the remaining modules have a target to hit.

| Resource                      | Guest | Advisee   | Advisor                | Admin     |
| ----------------------------- | ----- | --------- | ---------------------- | --------- |
| Service search / detail       | R     | R         | R                      | R         |
| Advisor public profile        | R     | R         | R                      | R         |
| Reviews                       | R     | R         | R                      | RD        |
| Categories / skills           | R     | R         | R                      | RW        |
| Own profile                   | —     | RW        | RW                     | RW        |
| Own identity document         | —     | —         | RW                     | R         |
| Advisor's own services        | —     | —         | RWD                    | RD        |
| Timeslots                     | R     | R         | RWD own                | R         |
| Bookings                      | —     | RW own    | R own + status         | RD        |
| Screening requests            | —     | RW own    | R + decide own service | R         |
| Invoices                      | —     | R own     | R own                  | RW        |
| Payouts                       | —     | —         | R own                  | RW        |
| Refund cases                  | —     | RW own    | R own                  | RW        |
| Chat rooms / messages / files | —     | RW member | RW member              | R flagged |
| Off-platform flags            | —     | —         | —                      | RW        |
| User reports                  | —     | W         | W                      | RW        |
| Users (list, suspend)         | —     | —         | —                      | RW        |

`R` read · `W` write · `D` delete · `—` no access at all (404, not 403 — do not confirm existence)

---

## 6. Module: Users

### `GET /api/v1/users/me` — `Advisee`

Returns the authenticated account owner's allowlisted base profile. Every signed-in account is an
Advisee, so this is the stable profile entry point for Advisees, Advisors, and Admins.

```jsonc
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "3f1c...",
    "displayName": "Somchai P.",
    "email": "owner@example.com",
    "emailVerified": false,
    "fullName": "Somchai Prasert",
    "avatarKey": null,
    "timezone": "Asia/Bangkok",
    "roles": ["ADVISEE", "ADVISOR"],
    "createdAt": "2026-08-01T09:00:00.000Z",
    "updatedAt": "2026-08-15T09:00:00.000Z",
  },
}
```

Roles are additive and returned in the stable order `ADVISEE`, `ADVISOR`, `ADMIN`. Advisor-specific
fields remain behind `/api/v1/advisors/me`; they are not conditionally added to this DTO.

### `PATCH /api/v1/users/me` — `Advisee`

Updates the authenticated owner's base profile. Body fields are optional: `displayName`, `fullName`,
and `timezone`. Email, verification state, account status, roles, and `avatarKey` are not accepted.

### `POST /api/v1/users/me/avatar` — `Advisee`

Uploads or replaces the authenticated owner's avatar using `multipart/form-data` with one required
`file` field. Only JPEG, PNG, and WebP files up to 5 MiB are accepted. The API generates the private
SeaweedFS object key and returns `{ "avatarKey": "avatars/<user-id>/<uuid>.webp" }` in the standard
success envelope. Clients cannot provide or choose object keys.

### `GET /api/v1/users/me/avatar` — `Advisee`

Returns a fresh private download URL for the authenticated owner's current avatar:

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "url": "http://localhost:8333/advisory-platform/...signed-query...",
    "expiresInSeconds": 300
  }
}
```

The URL is deliberately transient and must not be stored. Requests without an avatar return `404`.

### `DELETE /api/v1/users/me/avatar` — `Advisee`

Clears the authenticated owner's `avatarKey`. This operation is idempotent from the client's
perspective and returns the removed `{ avatarKey }` in the standard success envelope. The API then
best-effort removes the corresponding private SeaweedFS object; a cleanup failure does not restore the
database reference.

### `GET /api/v1/users/me/deletion-blockers` — `Advisee`

Returns the account owner's upcoming appointments that must be cancelled or completed before
account deletion. It includes future `PENDING_PAYMENT` and `BOOKED` appointments where the user is
either the Advisor or Advisee. Each appointment includes only its id, start time, and state.
`hasUnsettledEarnings` also reports whether the owner has a pending payout or a positive-net invoice
in `HELD_IN_ESCROW` or `RELEASED` that is not linked to a `PAID` payout for that Advisor. Failed payouts
do not settle invoices. Refunded invoices and zero-net invoices do not count as earnings.

### `DELETE /api/v1/users/me` — `Advisee`

Permanently closes the authenticated account and returns the pre-anonymization, allowlisted own-user
profile in the standard success envelope. The operation is atomic:

This domain endpoint is the supported account-deletion flow. It does not ask for a password; the
authenticated session authorizes the request. Do not substitute Better Auth's generic
`/api/auth/delete-user`: the domain endpoint anonymizes retained platform records and removes related
identity/proof data instead of deleting the user row and cascading through evidence records.

The API rechecks upcoming appointments inside the deletion transaction and returns `409` without
changing the account while any remain. The user interface can load the current appointment details
from `GET /api/v1/users/me/deletion-blockers`. Unsettled earnings are also checked inside that
transaction and block deletion. This uses historical invoice and payout records, never current
service prices. The response deliberately does not quote a withdrawable balance.

- all sessions and authentication accounts are deleted immediately;
- the user row is marked `DELETED` and direct identity fields are replaced with non-identifying
  values so FK-bound appointments, invoices, reports, and chat evidence remain valid;
- avatar references, Advisor identity submissions, claimed skills/proof metadata, notifications,
  and email verification records are erased;
- any Advisor profile is anonymized and its services are unpublished.

Consent and transactional/evidence records remain attached only to the pseudonymous internal UUID
where retention is necessary. A subsequent request with the old session receives `401`. The former
email address is no longer retained on the account and may be used for a new signup.

---

## 7. Module: Advisors

### `GET /api/v1/advisors` — `Public`

Search advisors. Backs Discovery. Must return in <3s (QR).

Query: `page`, `limit` (≤100), `skillId`, `categoryId`, `minPriceSatang`, `maxPriceSatang`,
`minRating`, `verifiedOnly` (bool), `q` (free text over displayName + headline).

Ordering is rule-based, not AI: category match, then rating, then popularity. Off-platform contact
detection uses versioned regex patterns. Advisors with confirmed flags are ranked down — **silently**. The response never reveals that a
penalty was applied.

```jsonc
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "items": [
      {
        "advisorId": "3f1c...",
        "displayName": "Somchai P.",
        "avatarKey": "avatars/3f1c.webp",
        "headline": "Manufacturing ops, 12 yrs",
        "badge": "IDENTITY_VERIFIED", // derived, see ER.README
        "skills": [
          {
            "skillId": "9a2...",
            "name": "Lean manufacturing",
          },
        ],
        "rating": 4.6,
        "reviewCount": 23,
        "priceFromSatang": 150000,
      },
    ],
    "total": 128,
    "page": 1,
    "limit": 20,
    "totalPages": 7,
  },
}
```

### `GET /api/v1/advisors/:id` — `Public`

Public profile: headline, bio, all claimed skills, published services, rating summary.

Never includes `fullName`, `email`, `nationalId`, `penaltyPoints`, or any document.

`404` if the advisor does not exist, is `SUSPENDED`, is not identity-verified, or has never
published a service. Suspension returns 404 rather than 403 — a 403 confirms the account exists.

### `GET /api/v1/advisors/:id/reviews` — `Public`

Paginated. Reviewer identified by their public display identity only. Includes `advisorReply` when
present. Written up with the rest of the module in section 11.

### Becoming an Advisor — the onboarding flow

Matches Figma's "Advisor onboarding" stages. Every route below is held by any **Advisee**, because
an applicant is still one.

| Step    | Route                                                    | Result                                                      |
| ------- | -------------------------------------------------------- | ----------------------------------------------------------- |
| Stage 1 | `POST /api/v1/advisors/me`                               | profile created, `verificationStatus: NONE`, role unchanged |
| Stage 2 | `POST /api/v1/advisors/me/identity-verification`         | ID card stored, `SUBMITTED`                                 |
| Stage 3 | `POST /api/v1/advisors/me/skill-proofs` (once per skill) | proof `PENDING`, skill claimed                              |
| Pending | `GET /api/v1/advisors/me` → `verificationStatus`         | `SUBMITTED` → pending screen                                |
| Admin   | `POST /api/v1/admin/identity-verifications/:id/approve`  | `VERIFIED` + Advisor role                                   |
| Admin   | `POST /api/v1/admin/identity-verifications/:id/reject`   | `REJECTED` + reason; may resubmit                           |

The role change applies on the applicant's next request: permission checks read `user.role` from
the database, not from the session cookie.

### `POST /api/v1/advisors/me` — `Advisee`

Opens the caller's Advisor application by creating `ADVISOR_PROFILES`. It does **not** grant the
Advisor role — see the flow above. There is no role selector at signup.

Body: `headline`, `bio`. Response: the own-profile DTO with `verificationStatus: "NONE"`.
`409` if the caller has already applied. The request is **not** idempotent.

### `GET /api/v1/advisors/me` — `Advisee` (own application)

Own profile response only. It has a dedicated allowlist and is not reused for public discovery or
admin lists, which each receive their own response DTO. `404` if the caller has not applied.

Includes `verificationStatus` (`NONE` | `SUBMITTED` | `VERIFIED` | `REJECTED`) so one call tells a
client which onboarding screen to show. Only `VERIFIED` means the account is an Advisor.

Deliberately excludes `penaltyPoints` — an advisor who can see their score will optimise against
the detector rather than stop.

### `PATCH /api/v1/advisors/me` — `Advisee` (own application)

Body: `headline`, `bio`. Both optional. Allowed while the application is pending as well.

### `PUT /api/v1/advisors/me/skills` — `Advisor` — _not implemented yet_

Replaces the claimed skill set. Body: `{ "skillIds": ["uuid", ...] }`.

Removing a skill soft-deletes its proof documents. Re-adding it restores only the skill claim, not
previous proof documents. `400` if any `skillId` is unknown. Until this exists, a skill is claimed
by uploading its proof (below).

### `POST /api/v1/advisors/me/identity-verification` — `Advisee` (own application)

Uploads the ID-card scan for review. `multipart/form-data` with one `document` part: JPG or PNG,
at most 50 MB (Figma Stage 2 rejects anything else).

The national ID **number is not submitted**: Figma's form never asks for it — the reviewer reads it
off the card. Storing `nationalIdEncrypted` / `nationalIdHash` (and the duplicate-identity check
they enable) is still open; it needs an encryption key in the environment.

Response echoes **status only**. Never the ID, never a document key or URL.

```jsonc
{
  "statusCode": 201,
  "message": "Identity submitted for review",
  "data": {
    "verificationStatus": "SUBMITTED",
    "submittedAt": "2026-08-06T07:22:00.000Z",
  },
}
```

| Code | When                                                                                        |
| ---- | ------------------------------------------------------------------------------------------- |
| 400  | no file, empty file, not JPG/PNG, or over 50 MB                                             |
| 404  | the caller has not applied (`POST /advisors/me` first)                                      |
| 409  | current status is `SUBMITTED` (under review) or `VERIFIED` — resubmit only after `REJECTED` |
| 503  | object storage is unavailable                                                               |

A resubmission after `REJECTED` clears the old ruling and deletes the replaced scan from storage.

### `GET /api/v1/advisors/me/identity-verification` — `Advisee` (own application)

Status, rejection reason and times. It does not return the storage key. `404` until something has been submitted.

### `POST /api/v1/advisors/me/skill-proofs` — `Advisee` (own application)

Uploads a certificate for one catalogue skill and claims that skill. `multipart/form-data`:
`skillId` (uuid) and `file` (JPG, PNG or PDF, at most 50 MB). Creates a `PENDING` proof record.
Approving or rejecting a proof does not change the skill claim or any public badge — identity is
the only verification (docs/ER.README.md). Thai file names are stored as sent.

`400` bad file or unknown `skillId` · `404` not applied · `503` storage unavailable.

### `GET /api/v1/advisors/me/skill-proofs` — `Advisee` (own application)

The caller's proof documents and their outcomes, paginated. An empty page, never a 404.
Storage keys are omitted from the response.

### Admin review queues — `Admin`

| Route                                                                                     |                                 |
| ----------------------------------------------------------------------------------------- | ------------------------------- |
| `GET /api/v1/admin/identity-verifications?status=SUBMITTED`                               | identity queue, oldest first    |
| `GET /api/v1/admin/identity-verifications/:advisorId`                                     | one record                      |
| `GET /api/v1/admin/identity-verifications/:advisorId/document-url`                        | short-lived ID scan URL         |
| `POST /api/v1/admin/identity-verifications/:advisorId/approve`                            | `200`; grants the Advisor role  |
| `POST /api/v1/admin/identity-verifications/:advisorId/reject`                             | `200`; body `{ "reason": "…" }` |
| `GET /api/v1/admin/skill-proofs` · `/:proofId`                                            | proof queue                     |
| `GET /api/v1/admin/skill-proofs/:proofId/document-url`                                    | short-lived proof URL           |
| `POST /api/v1/admin/skill-proofs/:proofId/approve` · `/:proofId/reject`                   | proof decision                  |

A file download URL is issued only to an Admin with the corresponding `read` permission, after
looking up the record by its resource id. The response is `{ "url", "expiresInSeconds" }`; URLs
expire after five minutes. Queue and owner DTOs omit the private storage key. The onboarding
review client should request the relevant `document-url` route when opening an uploaded file and
discard the URL after use; never construct an object-storage URL from a key.

A ruling is accepted only from `SUBMITTED` (identity) or `PENDING` (proof); anything else is `409`.
Not yet: masked national ID in the queue, and a `VERIFICATION_DECIDED`
notification.

---

## 8. Module: Advisor services

The following routes are for the authenticated Advisor who owns the services. A Service belongs to
one existing Availability Profile owned by that same Advisor. Prices are integer satang. The
availability profile is a scheduling configuration, not a client-managed list of slots.

`POST /api/v1/advisors/me/services` creates a Service. `GET /api/v1/advisors/me/services` returns
the standard offset-paginated own-Service list. `GET`, `PATCH`, and `DELETE`
`/api/v1/advisors/me/services/:serviceId` read, update, and delete only an owned Service. A lookup
outside the Advisor's ownership returns `404`. Deleting an unused Service removes its images and
screening questions in the same transaction. A Service referenced by consultation or screening
history returns `409` and remains intact; unpublish it to remove it from discovery.

Create and update fields are `categoryId`, `availabilityProfileId`, `name`, `description`,
`priceSatang`, `durationMinutes`, `dailyConsultationLimitMinutes`, `isPublished`,
`screeningRequired`, `trialEnabled`, and `trialDurationMinutes`.
`dailyConsultationLimitMinutes` is nullable, where `null` means unlimited.
`trialDurationMinutes` is required only when `trialEnabled` is true and must otherwise be absent.
The current module returns the owner-only allowlist:

```jsonc
{
  "id": "uuid",
  "advisorId": "uuid",
  "categoryId": "uuid",
  "availabilityProfileId": "uuid",
  "name": "Career coaching",
  "description": "Practical career planning",
  "priceSatang": 150000,
  "durationMinutes": 60,
  "dailyConsultationLimitMinutes": 120,
  "isPublished": false,
  "screeningRequired": false,
  "trialEnabled": true,
  "trialDurationMinutes": 30,
  "createdAt": "2026-08-29T00:00:00.000Z",
  "modifiedAt": "2026-08-29T00:00:00.000Z",
}
```

### Public service search and detail

`GET /api/v1/services` and `GET /api/v1/services/:serviceId` are `Public`. They return published
Services from active, non-banned Advisors only; unavailable, unpublished, suspended, banned, and
deleted services return `404` for the detail route. The search route uses normal offset pagination
and accepts optional `q` (text), `categoryId`, `advisorId`, `minPriceSatang`, and `maxPriceSatang`
filters. An inverted price range is `400`.

Search queries Postgres directly. The public allowlist is `id`, `advisorId`,
`categoryId`, `name`, `description`, `priceSatang`, `durationMinutes`, `screeningRequired`,
`trialEnabled`, `trialDurationMinutes`, `createdAt`, and `images`. It never reuses the owner DTO or
exposes availability profile, daily-limit, publishing, or other owner-only fields.

`images` is the Service's `service_images` rows as absolute URLs in `carousel_index` order; index 0
is reserved for the cover. An `object_key` that is already an `http(s)` URL is returned unchanged.
Any other key is a storage key, presigned on the detail route only: the search route reads every
listed Service's keys in one query and returns just the URL keys, so a page never waits on storage.
A key that cannot be presigned is left out rather than failing the request.

`GET /api/v1/admin/services?page=1&limit=20` is an Admin-only offset-paginated view of all
Services. It returns the same administrative allowlist above, including unpublished Services, so
operational staff can review ownership and publishing state without using an Advisor's own route.

---

## 9. Module: Chat

Chat rooms are created only by the appointment or granted-trial workflows. There is no public
room-create or membership-management endpoint. `POST /api/v1/bookings` links the booking to a room in
the same transaction as the appointment, its id on `service_appointments.chat_room_id`. There is
one conversation per Advisee, Advisor and Service: a further booking of a Service the pair has
booked before (another time, another package) joins the room of their earliest booking of it, and
only a new Service opens a room — one `chat_rooms` row stamped with the appointment's `createdAt`,
the Advisee and the Advisor as its two members. A reschedule's replacement keeps the original's
room, so the conversation carries on. Both are idempotent per appointment. The granted-trial workflow is not
implemented yet; until it is, tests and operational fixtures may create their linked room records
directly; clients may not.

Every HTTP route and socket event below requires an `ACTIVE` Better Auth cookie session. A user who
is not a room member receives `404`, not `403`, so room UUID probing does not reveal whether a room
exists.

### HTTP history and read model

- `GET /api/v1/chat/rooms?page=1&limit=20` lists only the current user's rooms, newest room first.
  Each item is
  `{ id, isAnonymous, lastReadAt, isMuted, unreadCount, createdAt, counterpart, lastMessage }`.
  `isMuted` is whether the current member has muted the room (see the mute route below).
  `unreadCount` counts only messages from other members strictly after this member's read marker.
  `counterpart` is the other member as `{ id, displayName, image }` (`image` is the public portrait
  URL or `null`, never a storage key), or `null` for an anonymous room or a room with no other member.
  `lastMessage` is the room's newest message in the message shape (the first item the messages
  route would return), or `null` in an empty room, so a list needs no per-room read.
- `GET /api/v1/chat/rooms/:chatRoomId/messages?limit=20&cursor=<opaque>` returns member-only
  history, newest message first. Omit `cursor` for the first page, then pass `nextCursor` back
  unchanged while `hasMore` is true. Ties are ordered by UUID so pagination remains stable when
  new messages arrive. Each message is `{ id, chatRoomId, senderUserId, message, createdAt }`.
  Malformed cursors return `400`. Message history does not calculate a total count.
- `PATCH /api/v1/chat/rooms/:chatRoomId/read` accepts `{ "messageId": "uuid" }` and returns
  `{ chatRoomId, memberUserId, messageId, lastReadAt }`. The message must belong to that room.
  Markers only move forward: a delayed request for an older message cannot make later messages
  unread again.
- `PATCH /api/v1/chat/rooms/:chatRoomId/mute` accepts `{ "muted": boolean }` (required) and returns
  the room in the room-list item shape above. Muting is per member: while a member has a room
  muted, a new message in it creates no `NEW_MESSAGE` notification and sends no device push to
  them. The message is still stored, still broadcast on the socket, and still counted in their
  `unreadCount`. Unmuting restores notifications for messages sent from then on; nothing missed
  while muted is backfilled. Repeating either call changes nothing (a repeated mute keeps the
  original `chat_members.muted_at`).

### Files

Chat files are member-authorized. Every route below resolves the file inside the room from the
path, so a member of one room cannot read a file id belonging to another; a non-member receives
`404` on all four, matching the room-probing rule above.

- `POST /api/v1/chat/rooms/:chatRoomId/files` takes `multipart/form-data` with one `file` part and
  returns the stored metadata. A file must be 1 byte to 50 MB and carry an accepted content type;
  anything else is `400`. The limit is enforced by Multer, again in the service, and finally by the
  `chat_files_size_range` check constraint, so a bypassed application check still cannot persist an
  oversized row. The accepted types are images (JPEG, PNG, WebP, GIF), PDF, plain text, CSV, the
  OOXML Office formats, and ZIP. Executables are deliberately absent.
- `GET /api/v1/chat/rooms/:chatRoomId/files?limit=20&cursor=<opaque>` returns the room file feed,
  newest first, in the same cursor envelope as message history.
- `GET /api/v1/chat/rooms/:chatRoomId/files/:fileId` returns `{ url, expiresInSeconds }`. The URL is
  signed per request and expires in five minutes. Signed URLs are never persisted; only the object
  key is stored, and the key is never exposed to clients.
- `DELETE /api/v1/chat/rooms/:chatRoomId/files/:fileId` removes the row and its object and returns
  the deleted metadata. Only the sender may delete: another member of the same room receives `403`,
  because that member can legitimately see the file and the refusal is an ownership decision.

`chat_files.expiry_date` is written on upload from a 180-day retention window. Nothing reads it
yet — the sweep that acts on it is outstanding AP-037 work.

Room listing uses the standard offset-pagination envelope. Message history uses the cursor envelope
`{ items, limit, nextCursor, hasMore }`. Both retain the repository-wide maximum `limit` of 100.

### Socket.IO

Connect to namespace `/chat` on the API origin. The browser sends the existing HttpOnly Better Auth
cookie during the Socket.IO handshake; do not put a session token in `auth`, query parameters, or
event payloads. Socket CORS uses the same `TRUSTED_ORIGINS` allowlist as HTTP and allows
credentials. Missing sessions fail the handshake with `401`; inactive accounts fail it with `403`.

Client-to-server events:

| Event        | Payload                     | Successful acknowledgement |
| ------------ | --------------------------- | -------------------------- |
| `chat:join`  | `{ chatRoomId }`            | `{ chatRoomId }`           |
| `chat:leave` | `{ chatRoomId }`            | `{ chatRoomId }`           |
| `chat:send`  | `{ chatRoomId, message }`   | persisted message          |
| `chat:read`  | `{ chatRoomId, messageId }` | updated read state         |

`message` is trimmed, must not be blank, and is limited to 4,000 characters. The server persists it
before emitting `chat:message` to clients currently joined to `chatRoomId`. A read update emits
`chat:read` to the same joined clients. A free-trial request sent, granted or declined in the room
emits `chat:trial` with the request (as `GET /chat/rooms/:chatRoomId/trial-requests` returns it).
Socket errors use the standard Socket.IO `exception` event
with `{ statusCode, message }`; handshake failures use `connect_error` with that object in `data`.

Room subscriptions are connection-local. After reconnecting, a client lists its rooms, emits
`chat:join` for the visible/active rooms again, and fetches HTTP history. This history reconciliation
is how messages sent during the disconnected interval are recovered; realtime delivery is not
treated as durable acknowledgement.

---

## 10. Availability and booking

The implemented scheduling contract uses these routes, all under the standard response envelope:

- `GET` / `PUT /api/v1/advisors/me/availability/global` reads or updates the Advisor's one Global
  Availability record. The slot interval stays fixed at 30 minutes; the mutable values are buffer,
  horizon, minimum booking notice, and optional daily consultation-minute limit.
- `GET` / `POST /api/v1/advisors/me/availability/profiles`, plus `PATCH` / `DELETE`
  `/api/v1/advisors/me/availability/profiles/:profileId`, manage Advisor-owned reusable Profiles.
  A write replaces the supplied weekly, specific-date, and blocked windows atomically. Deletes are
  soft deletes. Profile responses include `weeklyWindows`, `specificWindows`, and `blockedPeriods`
  so clients can reconstruct the full Advisor-local scheduling configuration.
- `GET /api/v1/services/:serviceId/slots?from=YYYY-MM-DD&to=YYYY-MM-DD` requires an authenticated
  Advisee and returns derived candidate `{ startTime, endTime }` pairs for a published Service.
  For a screened Service, the Advisee must have an `ACCEPTED` screening request before this route
  exposes slots. The inclusive date range is bounded to 90 days. Blocked periods, existing
  availability-blocking appointments, global notice/horizon, service duration, and both global
  and per-Service daily consultation limits are applied. With `trial=true` the slots are cut to
  the Service's trial length and the screening gate does not apply; instead the Advisee needs a
  `GRANTED` free-trial request whose trial is not booked yet (a cancelled trial booking gives it
  back). A trial is never combined with `packageId`.
- `POST /api/v1/bookings` accepts `{ serviceId, startTime }` from an authenticated Advisee and
  creates a `PENDING_PAYMENT` consultation appointment. With `trial: true` it books the Advisee's
  granted free trial instead: a `TRIAL` appointment at the trial length, `BOOKED` at once with no
  invoice, and both people are notified as for a paid booking. A rescheduled trial stays a trial. It rejects self-booking and any time that
  is not currently a derived slot. The Advisor-wide PostgreSQL exclusion constraint is the final
  atomic overlap guard and its violation is returned as `409 Timeslot already booked`.
  A client must not treat `409` as the usual outcome of losing a race: because booking creation
  takes the per-Advisor advisory lock and rederives eligibility under it, the loser of two
  simultaneous requests normally sees `400 Timeslot is not available` instead. The `409` is the
  guard behind that, reached only if the constraint itself is violated. Both are proven against
  real Postgres by `test/booking-concurrency.e2e-spec.ts` and
  `bookings.repository.integration-spec.ts`.
- `GET /api/v1/bookings/me` and `GET /api/v1/advisors/me/bookings` return the respective
  paginated participant views. Advisor pagination validates and transforms `page`/`limit`
  as numbers (defaults 1/20); invalid values return `400`.
- `GET /api/v1/advisors/me/bookings/:bookingId` returns an advisor-only detail projection:
  the participant-facing names and appointment fields plus `chatRoomId` and
  `latestScreeningRequestId`, both nullable. Only the owning advisor can read it;
  other advisors receive `404`, advisees receive `403`, unauthenticated callers receive
  `401`, and malformed UUIDs receive `400`. The screening identifier is the latest submitted
  request for this service and advisee, ordered by creation time then ID. It is **not** a
  historical snapshot tied to the appointment. Fetch its answers through the existing
  advisor-owned screening detail route. No participant email or legal name is added.
- `GET /api/v1/bookings/:bookingId` returns one appointment to either of its two participants and
  `404` to anybody else, so an Advisor and an Advisee share one detail route.
- `POST /api/v1/bookings/:bookingId/meeting` gives either participant the session's video call as
  `{ url }`: a Jitsi room on `https://meet.jit.si`, named `advisory-<random uuid>` the first time
  it is opened and stored in `service_appointments.jitsi_room_name`, so both participants reach the
  same room. Anyone who knows the name can join, so the name is never in a list or a notification.
  `404` for a non-participant, `409` unless the appointment is `BOOKED` or `IN_PROGRESS`. A
  `BOOKED` room opens 10 minutes before `startTime` and closes at `endTime` (`400` outside that);
  an `IN_PROGRESS` one stays open, so a dropped call can be rejoined when the session runs over.

### Booking state machine

`appointmentStateEnum` has six values. `PENDING_PAYMENT` is the only state `POST /api/v1/bookings`
writes; every later value is reached through exactly one of the transitions below. `COMPLETED`,
`CANCELLED`, and `NO_SHOW` are terminal.

| From | To | Actor | Route |
| --- | --- | --- | --- |
| — | `PENDING_PAYMENT` | Advisee | `POST /api/v1/bookings` |
| `PENDING_PAYMENT` | `BOOKED` | Payment module, in process | none — see the payment seam below |
| `PENDING_PAYMENT`, `BOOKED` | `CANCELLED` | Advisee | `POST /api/v1/bookings/:bookingId/cancel` |
| `PENDING_PAYMENT`, `BOOKED` | `CANCELLED` | Advisor | `POST /api/v1/advisors/me/bookings/:bookingId/cancel` |
| `PENDING_PAYMENT`, `BOOKED` | `CANCELLED` plus a new appointment | Advisee | `POST /api/v1/bookings/:bookingId/reschedule` |
| `BOOKED` | `IN_PROGRESS` | Advisor | `POST /api/v1/advisors/me/bookings/:bookingId/start` |
| `BOOKED` | `NO_SHOW` | Advisor | `POST /api/v1/advisors/me/bookings/:bookingId/no-show` |
| `IN_PROGRESS` | `COMPLETED` | Advisor | `POST /api/v1/advisors/me/bookings/:bookingId/complete` |

Every transition route takes no request body except `reschedule`, which takes `{ startTime }`, and
every one returns the appointment through `BookingResponseDto` under the standard envelope.

**Errors.** `404` when the booking does not exist or the caller is not the party the route is
written for — a non-participant must not be able to distinguish the two. `409` when the appointment
is not in a state the transition accepts, including a repeated call on a terminal state. `400` for
`no-show` before `startTime` has passed, and for a `reschedule` target that is not a currently
derived slot. A `reschedule` whose new time loses the Advisor-wide exclusion race returns `409`
exactly as `POST /api/v1/bookings` does.

**Transitions are conditional updates.** Each one updates `WHERE id = :id AND state IN (:accepted)`
and treats an empty result as the `409`, so two simultaneous calls cannot both succeed and no
transition needs its own read-then-write lock.

**Cancellation and availability.** A cancellation always writes `state`, `cancelledAt`, and
`cancelledByUserId` together, which is what the existing
`service_appointments_cancellation_metadata_consistent` check requires. It then applies the rule
from the 22 August meeting through `blocksAvailability`: the range reopens
(`blocksAvailability = false`) only when `startTime` is still at least the Advisor's
`minimumBookingNoticeMinutes` away at the moment of cancellation. Otherwise the row keeps
`blocksAvailability = true` and the time stays unavailable to everybody. Because the Advisor-wide
exclusion constraint is declared `WHERE ("blocks_availability")` and slot derivation already filters
on the same column, this one flag is the entire mechanism — no availability code changes.

**Rescheduling** is a cancellation plus a new booking in one transaction, under the same per-Advisor
advisory lock `POST /api/v1/bookings` takes. The old appointment is cancelled first, so a booking
whose cancellation reopens its range can be moved within that same range. The new appointment keeps
the original's `state` and `serviceId`; it is not a fresh `PENDING_PAYMENT` row, because an already
paid appointment must not ask the Advisee to pay twice. Refunding a reschedule that crosses a
payment boundary is the payment module's decision, not booking's.

**The Advisee's limits (section 6 of the terms).** The rules live in
`src/modules/bookings/booking-policy.ts`.

- A booking is rescheduled once. `reschedule` and `reschedule-slots` return `409` for a booking
  already moved, or one that starts in under 12 hours.
- The new time is at most 30 days (30 x 24 hours) after the start first booked. A later time returns
  `400`, and `reschedule-slots` does not offer it.
- An Advisor is a no-show when a `BOOKED` appointment is more than 15 minutes past its start and was
  never started; that is the only record of attendance. The Advisee may then cancel for the full fee,
  or reschedule without the once-only and 12-hour rules, and that move does not use up their one.
- `GET /api/v1/bookings/:bookingId` returns `adviseeOptions` to the Advisee (`null` to the Advisor):
  `canReschedule`, `rescheduleRefusal`, `latestRescheduleStart`, `canCancel`, and `refundShare`.
  Clients read these rather than recomputing the rules.
- `refundShare` is `1` with 24 hours or more to go, `0.5` under 24 hours up to the start, `0` after
  it, and `1` for an Advisor no-show. It is `null` when nothing was paid. Computing the amount,
  deducting the provider fee, and moving money belong to the refund work
  (`adviseeRefundShare` is the function to reuse).
- An Advisor's own cancellation: the published terms give the Advisee the full fee back. The team has
  yet to confirm this for the API.

**The payment seam.** `BookingsModule` exports `BookingsService`, and
`BookingsService.confirmPayment(bookingId)` owns `PENDING_PAYMENT` → `BOOKED`. The payment webhook
calls that method in process; it never writes `service_appointments.state` itself, and booking
exposes no HTTP route for the transition. The call is idempotent — an appointment already past
`PENDING_PAYMENT` is returned unchanged rather than raising — because a signed webhook may be
redelivered.

**Deliberately unspecified.** Nothing auto-advances on a clock: `IN_PROGRESS`, `COMPLETED`, and
`NO_SHOW` are all Advisor actions, and no scheduled job moves an appointment. `start` has no time
window because the meeting summary never set one. Both are product decisions, not defaults to
invent here.

Screening requests and refund cases have separate APIs. A cancellation only changes the booking;
it does not create a refund case or issue a payment refund. An Advisee with an invoice for one of
their appointments can open a case with `POST /api/v1/refunds` using `{ invoiceId, reason }` and
read their cases from `GET /api/v1/refunds/me`. The response status is `OPEN`, `APPROVED`, or
`REJECTED`; it is not included in `BookingResponseDto`. The payment owner remains responsible for
Omise refunds and any policy that connects cancellation or rescheduling to a refund. Client flows
that show refund-request status must read the separate refund-case API and correlate by invoice id.

### Availability and slots

- Each Advisor has exactly one Global Availability configuration: a fixed 30-minute slot interval,
  optional buffer, booking horizon (60 days by default), minimum booking notice, and optional daily
  consultation-minute limit. A minimum notice is stored as minutes even when the UI collects a
  number of minutes, hours, or days.
- An Advisor can own several reusable Availability Profiles. A Service selects one Profile; the
  profile remains soft-deleted rather than erased when it has historical use.
- A Profile has non-overlapping weekly windows, specific-date windows, and full-day or partial-day
  blocked periods. A blocked period always overrides specific-date and weekly availability.
- Profile dates and wall-clock window times are interpreted in the Advisor's IANA `timezone`.
  Slot responses use `timestamptz`/ISO UTC instants. Invalid Advisor timezones and local times
  skipped by daylight-saving transitions are rejected rather than silently shifted.
- Candidate start times follow the fixed 30-minute interval. Service and Trial durations need only
  be positive; a duration does not change the start-time grid. Availability is derived; it is not a
  client-managed list of independently bookable slot records.
- A booking blocks the advisor across all of their Services and Profiles through its consultation
  range plus the configured buffer. Daily limits count consultation minutes only, not buffer time.
- Booking creation takes a transaction-scoped advisory lock keyed by Advisor and rederives the
  requested slot after acquiring it. This makes global/per-Service daily-limit decisions atomic
  across simultaneous non-overlapping requests. The exclusion constraint remains the final guard
  for overlapping ranges.
- Specific-date windows add exceptional availability to the recurring weekly windows for that
  date. Overlapping ranges are merged before candidate slots are derived. Blocked periods then
  remove time from the combined result.
- A cancellation reopens its original range only when the time remaining still satisfies the
  minimum booking notice. Otherwise it remains unavailable. Every reschedule is a cancellation
  followed by a new booking and refund flow.

### Screening and trial

- A Service with `screeningRequired` requires submitted answers and an Advisor `ACCEPTED` decision
  before an Advisee can select a paid appointment time. A declined request notifies the Advisee.
- Trial is independent from screening. The 22 August meeting summary requires both an
  Advisee-initiated Trial request that the Advisor can grant or decline and an Advisor-created
  direct grant. An Advisee may use one Trial per Service. The exact request/decision DTOs and state
  transitions are not implemented yet; a granted Trial uses the Service's Availability Profile and
  configured Trial duration.

### Payment, payout, and refund

- Advisees pay the full amount during booking. Invoice amounts and fees are integer satang.
- An invoice becomes payout-eligible seven days after its consultation completes. The current
  payout transfer fee is 2,000 satang; it is recorded on the payout rather than silently inferred.
- Refund requests contain a written reason plus zero or more uploaded evidence files. An Admin
  reviews the request and may contact both participants for additional information.
- When either participant cannot attend, the appointment is cancelled before Omise performs the
  refund. Advisor-originated cancellation also feeds the separate behavior-penalty workflow.

### Explicit Project 1 boundary

- Availability belongs to Advisors only. Advisee calendars, Google Calendar conflict checks, and
  special daylight-saving-time behavior are future work; all persisted appointment timestamps still
  use `timestamptz`.

---

## 11. Module: Reviews

A review belongs to one consultation, so `service_reviews` takes the appointment's id as its
primary key and every route addresses it as that booking's subresource. There is no review id.

| Route                                                | Role      | Purpose                             |
| ---------------------------------------------------- | --------- | ----------------------------------- |
| `POST /api/v1/bookings/:bookingId/review`            | `Advisee` | Rate a consultation you attended    |
| `PUT /api/v1/bookings/:bookingId/review`             | `Advisee` | Rewrite your own rating and comment |
| `GET /api/v1/bookings/:bookingId/review`             | Either participant | Read one review            |
| `GET /api/v1/advisors/me/reviews`                    | `Advisor` | Paginated list of reviews received  |
| `PATCH /api/v1/advisors/me/reviews/:bookingId/reply` | `Advisor` | Write or rewrite the reply          |
| `GET /api/v1/advisors/:advisorId/reviews`            | `Public`  | Paginated public list               |
| `GET /api/v1/advisors/:advisorId/reviews/summary`    | `Public`  | Score and star distribution         |
| `GET /api/v1/advisors/reviews/summaries?ids=a,b,c`   | `Public`  | The same summary for up to 100 advisors at once, `{ items: [{ advisorId, average, total, distribution }] }`; an advisor the single route would 404 is left out |

**What may be reviewed.** Only an appointment in `COMPLETED`, and only by its Advisee — a
consultation is rated after it has happened. `stars` is an integer 1–5, enforced both by the DTO
and by the `service_reviews_stars_range` check constraint. `comment` is optional; the rating stands
without one. `comment` and `advisorReply` are each capped at 4,000 characters, the same bound
`chat:send` already uses.

**Errors.** `404` when the booking does not exist, when the caller is not the party the route is
written for, or when a reply is attempted on a consultation carrying no review — a non-participant
must not be able to tell those apart. `409` in two distinct shapes, because the clients show them
differently: `This consultation has already been reviewed` for a second `POST`, and
`A consultation can only be reviewed once it is completed` for one that has not finished.

**The two sides do not overwrite each other.** `PUT` writes `stars` and `comment` only, leaving
`advisorReply` where it is; `PATCH .../reply` writes `advisorReply` only. An Advisee correcting
their rating therefore never erases the Advisor's answer.

**Response.** Every route returns `ReviewResponseDto`: the review, plus the consultation it came
from (`serviceName`, `serviceDurationMinutes`, `appointmentStartTime`) and its author's public
display identity (`reviewerDisplayName`, `reviewerAvatarKey`). No route — the Advisor's own list
included — carries `fullName`, `email`, or anything else from the field-level rules in section 4.

**Summary.** `average` is rounded to one decimal, the precision the score is displayed at, and is
null when nothing has been rated. `distribution` always holds five entries ordered 5 to 1, so a
star nobody has given reads as a zero rather than a missing key. The route is public and the
Advisor's own screen reads it with their own id, so the number on a public profile and the number
above their own list cannot drift apart.

A suspended or banned Advisor is `404` on both public routes, not `403` — consistent with
`GET /api/v1/advisors/:id`.

**Not covered here.** The access matrix gives Admin `RD` on reviews; the delete belongs with the
rest of the admin operations and is not written yet.

---

## 12. Not yet written

Public Service/advisor discovery · Availability Profile inline creation/automatic naming ·
multi-session booking · screening management · Trial request/direct grant workflow · payments &
payouts · refunds · notifications · trust & safety · remaining admin operations

The booking path still has open gates: multi-session request semantics, and the payment lifecycle
that drives `PENDING_PAYMENT` to `BOOKED`. Concurrency is proven against real Postgres by
`test/booking-concurrency.e2e-spec.ts`.
