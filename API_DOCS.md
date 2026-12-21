# Tutly Platform — Complete API Reference Guide

> Machine-readable contract: [openapi.yaml](./openapi.yaml) (OpenAPI 3.1.0)

## 1. Architecture & Base URLs

Tutly exposes four API surfaces across the monorepo:

| Surface | Base URL (Prod) | Base URL (Local) | Protocol / Format |
| --- | --- | --- | --- |
| **tRPC Primary API (39 routers)** | `https://learn.tutly.in/api/trpc` | `http://localhost:3000/api/trpc` | HTTP + `superjson` RPC |
| **Versioned REST v1 (`/api/v1/*`)** | `https://learn.tutly.in/api/v1` | `http://localhost:3000/api/v1` | JSON + RFC 7807 `application/problem+json` |
| **Core Platform HTTP Routes (`/api/*`)** | `https://learn.tutly.in/api` | `http://localhost:3000/api` | JSON / Multipart / Git Smart HTTP / Binary |
| **Remote MCP Server** | `https://learn.tutly.in/mcp` | `http://localhost:3000/mcp` | Streamable HTTP JSON-RPC 2.0 |
| **Standalone Express (`apps/api`)** | — | `http://localhost:<PORT>` | JSON diagnostic endpoints |

---

## 2. Authentication & Authorization

### Credential Types

| Mechanism | Header / Cookie | Used By |
| --- | --- | --- |
| **Browser Session Cookie** | `Cookie: better-auth.session_token=<token>` | Web app, tRPC, `/api/v1/*`, `/api/fsrelay`, `/api/git/*`, `/api/config` |
| **API Key (Bearer)** | `Authorization: Bearer tutly_sk_<key>` | External integrations, CLI, tRPC, `/api/v1/*` |
| **API Key (Header)** | `x-api-key: tutly_sk_<key>` | Alternate API key header (same `resolveSession` path) |
| **Session Bearer Token** | `Authorization: Bearer <session_token>` | Mobile / native Expo apps, tRPC, `/api/v1/*`, Git proxy |
| **Service Token** | `x-service-token: <TEST_RUNNER_SECRET>` | `/api/test-runner/claim`, `/api/test-runner/callback` (constant-time check) |
| **OAuth 2.0 Access Token (JWT)** | `Authorization: Bearer <jwt>` | `POST /mcp` (`aud = MCP_RESOURCE_URL`) |
| **Git Smart HTTP Basic** | `Authorization: Basic base64(user:session_token)` | `/api/git/{type}/{id}/...` |
| **Workspace JWT** | `?token=<hs256_jwt>` | `/api/vscode/verify` (signed with `TUTLY_VSCODE_SECRET`) |
| **Zoom Webhook HMAC** | `x-zm-signature: v0=<hex>` + `x-zm-request-timestamp` | `POST /api/zoom/webhooks` (`<= 300s` window) |

API keys are minted at **`/tutor/api-keys`** (available to `INSTRUCTOR`, `ADMIN`, `SUPER_ADMIN`).

### Role Hierarchy

Grants in `packages/auth/src/permissions.ts` compose as strict supersets:

```text
STUDENT ⊆ MENTOR ⊆ INSTRUCTOR ⊆ ADMIN ⊆ SUPER_ADMIN
```

---

## 3. Global Standards (`/api/v1/*`)

- **Success Envelope:** `{ "data": <payload>, "requestId": "<uuid>", "meta": { ... } }` (`meta` present on paginated lists).
- **Correlation ID:** Pass `X-Request-Id` (1–128 chars `[A-Za-z0-9._:-]`). Echoed on every response alongside `X-API-Version: v1`.
- **Pagination:** Query params `page` (default `1`) and `limit` (default `20`, max `100`) return `{ page, limit, total, totalPages, hasNext, hasPrev }`.
- **Idempotency:** Pass `Idempotency-Key` (8–128 chars, 24h TTL) on supported `POST` mutations. Replays return `X-Idempotent-Replay: true`; payload mismatch returns `409 Conflict`.
- **Rate Limits:** Sliding-window per user (`100 req/min` default, `30/min` meeting create, `20/min` registration retry, `15/min` sync). Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, plus `Retry-After` on `429`.
- **Timestamps:** UTC ISO 8601 (`2026-06-15T13:00:00.000Z`).
- **RFC 7807 Problem Details (`application/problem+json`):**

```json
{
  "type": "https://docs.tutly.in/errors/validation-error",
  "title": "Validation Error",
  "status": 400,
  "detail": "Request body validation failed",
  "instance": "/api/v1/zoom/meetings",
  "code": "VALIDATION_ERROR",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "errors": [{ "field": "duration", "message": "Must be >= 5", "code": "too_small" }]
}
```

> **Legacy `/api/*` routes** return `{ "error": "<message>" }` with appropriate HTTP status codes.

---

## 4. Core Platform HTTP / REST Endpoints

### 4.1 System, CLI & Auth Discovery

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/cli/latest-version` | Public | Returns `{ "version": "1.4.2" }` from npm (cached 1h; `"0.0.0"` on 404). |
| `GET`/`POST` | `/api/auth/[...all]` | Public / Session | Better Auth catch-all (sign-in, session, OAuth, API keys, JWKS). |
| `GET` | `/.well-known/oauth-authorization-server` | Public | RFC 8414 OAuth 2.0 Authorization Server metadata. |
| `GET` | `/.well-known/oauth-protected-resource` | Public | RFC 9728 OAuth 2.0 Protected Resource metadata (MCP). |
| `GET` | `/status` *(Express `apps/api`)* | Public | Returns `{ "ok": true }`. |
| `GET` | `/message/:name` *(Express `apps/api`)* | Public | Returns `{ "message": "hello <name>" }`. |

```bash
curl -sS https://learn.tutly.in/api/cli/latest-version
# { "version": "1.4.2" }
```

---

### 4.2 Workspaces & VS Code

#### `GET /api/config`
Issues a 24-hour HS256-signed JWT (`TUTLY_VSCODE_SECRET`) containing workspace setup/dev/test commands, preview ports, and readonly paths.

| Parameter | In | Required | Description |
| --- | --- | --- | --- |
| `assignmentId` | query | Yes | Assignment (`Attachment`) ID. |
| `workspaceToken` | query | No | Optional runner workspace key. |

```bash
curl -sS "https://learn.tutly.in/api/config?assignmentId=<uuid>" \
  -H "Cookie: better-auth.session_token=<token>"
```

**200 OK**
```json
{ "success": true, "config": "eyJhbGciOiJIUzI1NiJ9..." }
```

**Errors:** `400` (`Missing assignmentId`), `404` (`Assignment not found`), `500` (`Internal server error`).

#### `GET /api/vscode/verify`
Verifies an HS256 workspace JWT issued by `/api/config` and returns its decoded payload.

```bash
curl -sS "https://learn.tutly.in/api/vscode/verify?token=<jwt>"
```

**Errors:** `400` (`Missing token`), `401` (`Invalid or expired token`), `500`.

---

### 4.3 Git & FS Relay

#### `GET /api/fsrelay`
Reads files/directories (`operation=contents`) or downloads a ZIP archive (`operation=archive`) from the enrolled user's Gitea repo. **Auth:** Session cookie (enrolled in course).

| Parameter | In | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `assignmentId` | query | Yes | — | Assignment ID. |
| `operation` | query | Yes | — | `contents` or `archive`. |
| `path` | query | No | `""` | Relative path inside repo. |
| `ref` | query | No | `main` | Git branch/ref. |

```bash
curl -sS "https://learn.tutly.in/api/fsrelay?assignmentId=<uuid>&operation=contents&path=src&ref=main" \
  -H "Cookie: better-auth.session_token=<token>"
```

#### `POST /api/fsrelay`
Commits file updates to `main` in Gitea (`operation=commit`). **Auth:** Session cookie (enrolled in course).

```bash
curl -sS -X POST "https://learn.tutly.in/api/fsrelay?assignmentId=<uuid>&operation=commit" \
  -H "Cookie: better-auth.session_token=<token>" \
  -H "Content-Type: application/json" \
  -d '{ "message": "Solve task 1", "files": [{ "path": "src/index.js", "content": "export const x = 1;", "status": "updated" }] }'
```

#### `GET /api/git/create` & `POST /api/git/create`
- `GET`: Checks if a `TEMPLATE` or `SUBMISSION` repo exists for `assignmentId` and returns clone URL.
- `POST`: Creates a Gitea template repo (instructors/admins) or generates a student submission repo from the template (students/mentors).

```bash
curl -sS -X POST https://learn.tutly.in/api/git/create \
  -H "Cookie: better-auth.session_token=<token>" \
  -H "Content-Type: application/json" \
  -d '{ "assignmentId": "<uuid>", "type": "SUBMISSION" }'
```

**200 OK**
```json
{
  "success": true,
  "repoUrl": "https://user:token@learn.tutly.in/api/git/submission/<id>.git",
  "expiresAt": "2026-06-22T13:00:00.000Z",
  "submissionId": "<uuid>"
}
```

#### `POST /api/git/upload`
Accepts `multipart/form-data` (`assignmentId`, `file` ZIP, optional `action=SUBMIT|SAVE`), validates readonly paths for students, commits/pushes to Gitea, and marks `status="SUBMITTED"` on `SUBMIT`.

```bash
curl -sS -X POST https://learn.tutly.in/api/git/upload \
  -H "Cookie: better-auth.session_token=<token>" \
  -F "assignmentId=<uuid>" \
  -F "action=SUBMIT" \
  -F "file=@solution.zip"
```

#### `GET / POST /api/git/{type}/{id}/{gitPath}`
Smart HTTP Git proxy to Gitea (`type`: `assignment` | `submission`; allowed paths: `info/refs`, `git-upload-pack`, `git-receive-pack`, `archive/<ref>.(zip|tar.gz)`). Supports session cookie, Bearer token, query `?token=`, and HTTP Basic (`password` = session token).

---

### 4.4 Test Runner Service API

Protected by constant-time `x-service-token` verification against `TEST_RUNNER_SECRET`.

#### `POST /api/test-runner/claim`
Atomically transitions a `QUEUED` `SubmissionTestRun` to `RUNNING` and returns merged runner-audience template + submission files (base64-encoded `sandboxTemplate`).

```bash
curl -sS -X POST https://learn.tutly.in/api/test-runner/claim \
  -H "x-service-token: $TEST_RUNNER_SECRET" \
  -H "Content-Type: application/json" \
  -d '{ "testRunId": "<uuid>" }'
```

#### `POST /api/test-runner/callback`
Records test results, Jest report JSON, score, and optional artifact IDs.

```bash
curl -sS -X POST https://learn.tutly.in/api/test-runner/callback \
  -H "x-service-token: $TEST_RUNNER_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "testRunId": "<uuid>",
    "status": "PASSED",
    "results": [{ "title": "adds numbers", "visibility": "VISIBLE", "passed": true, "points": 10 }]
  }'
```

---

### 4.5 Remote MCP Server

#### `POST /mcp`
Stateless Streamable HTTP MCP endpoint (`@modelcontextprotocol/sdk`). Requires OAuth 2.0 Bearer JWT with `aud = MCP_RESOURCE_URL`. Executes `@tutly/mcp-tools` in-process via `createCaller`.

```bash
curl -sS -X POST https://learn.tutly.in/mcp \
  -H "Authorization: Bearer <oauth_jwt>" \
  -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }'
```

---

## 5. Zoom Integration REST v1 (`/api/v1/zoom/*`)

| Method | Path | Roles | Idempotent | Summary |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/zoom/status` | Staff | — | Connection status, email, plan, policy flags |
| `GET` | `/api/v1/zoom/oauth/connect` | Staff | — | Start OAuth 2.0 (`302` or `?format=json`) |
| `GET` | `/api/zoom/oauth/callback` | Public | — | Atomic state consume, AES-256-GCM token save |
| `DELETE` | `/api/v1/zoom/disconnect` | Staff | — | Delete stored encrypted Zoom tokens |
| `GET` | `/api/v1/zoom/meetings` | All | — | Paginated/filtered meetings (`role`, `status`, `search`, `sortOrder`) |
| `POST` | `/api/v1/zoom/meetings` | Staff | Yes | Create meeting & register participants (`30 req/min`) |
| `GET` | `/api/v1/zoom/meetings/:id` | Owner / Assigned | — | Meeting detail (`participants[]` only for owner) |
| `PATCH` | `/api/v1/zoom/meetings/:id` | Owner | — | Update/reschedule meeting & reconcile participants |
| `DELETE` | `/api/v1/zoom/meetings/:id` | Owner | — | Cancel meeting in Zoom & mark `cancelled` |
| `POST` | `/api/v1/zoom/meetings/:id/start` | Owner | — | Fetch **fresh** host `start_url` |
| `POST` | `/api/v1/zoom/meetings/:id/join` | Assigned | — | Caller's unique registrant `join_url` (no `?uname=`) |
| `POST` | `/api/v1/zoom/meetings/:id/registrations/retry` | Owner | Yes | Retry `failed` registrations (`20 req/min`) |
| `POST` | `/api/v1/zoom/meetings/:id/attendance/sync` | Owner | Yes | Pull all pages, sum multi-session minutes (`15 req/min`) |
| `GET` | `/api/v1/zoom/meetings/:id/attendance` | Owner | — | Paginated attendance report & unmatched guests |
| `GET` | `/api/v1/zoom/attendance/me` | All | — | Caller's paginated attendance history |
| `POST` | `/api/v1/zoom/meetings/:id/recordings/sync` | Owner | Yes | Idempotent cloud recording sync (`15 req/min`) |
| `GET` | `/api/v1/zoom/meetings/:id/recordings` | Owner / Assigned | — | Sanitized recording metadata (`streamUrl` only) |
| `GET` | `/api/v1/zoom/recordings/me` | All | — | Caller's paginated recordings library |
| `GET` | `/api/zoom/recordings/:recordingId/stream` | Owner / Assigned | — | Access-controlled `Range` proxy or S3 `302` redirect |
| `DELETE` | `/api/v1/zoom/recordings/:recordingId` | Owner | — | Delete recording & mirrored S3 object |
| `POST` | `/api/zoom/webhooks` | Zoom HMAC | Yes | Raw-body HMAC verification, CRC validation, async sync |

```bash
# Example: Create Zoom meeting with Idempotency-Key
curl -sS -X POST https://learn.tutly.in/api/v1/zoom/meetings \
  -H "Authorization: Bearer tutly_sk_your_key" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: idem-week4-dsa-20260615" \
  -d '{
    "title": "Week 4 Live DSA Session",
    "startTime": "2026-06-15T18:30",
    "duration": 90,
    "timezone": "Asia/Kolkata",
    "autoRecording": "cloud",
    "studentIds": ["stu-uuid-1"],
    "mentorIds": ["men-uuid-1"]
  }'
```

---

## 6. Complete tRPC API Catalog (39 Routers)

All primary application operations are served via `GET|POST /api/trpc/{router}.{procedure}` using `superjson` (`{ "json": <input> }`).

```bash
# Query example
curl -sS "https://learn.tutly.in/api/trpc/courses.getAllCourses" \
  -H "Authorization: Bearer tutly_sk_your_key"

# Mutation example
curl -sS -X POST "https://learn.tutly.in/api/trpc/bookmarks.toggleBookmark" \
  -H "Authorization: Bearer tutly_sk_your_key" \
  -H "Content-Type: application/json" \
  -d '{ "json": { "category": "CLASS", "objectId": "<class-uuid>" } }'
```

| Router | Procedures & Auth Gate |
| --- | --- |
| `agent` | `courses.{list, upsert, delete}`, `classes.{list, get, upsert, delete}`, `assignments.{list, get, upsert, delete}`, `attendance.{summary, import, clear}`, `resolve.{lookup, whoami}` *(all `protected` with runtime checks)* |
| `aiQuery` | `getAvailableModels` *(staff)*, `executeAIQueryCombined` *(staff)* |
| `assignments` | `getAssignmentDetailsForSubmission`, `getAssignmentsPageData`, `getAssignmentDetailData`, `getAssignmentEvaluateData`, `getTutorStudentAssignmentsData`, `getCourseStudentStats`, `getAssignmentsDashboardData`, `updateWorkspaceConfig`, `createWorkspaceStarterUpload` *(protected)* |
| `attachments` | `createAttachment` *(`assignment:create`)*, `updateAttachment` *(`assignment:update`)*, `deleteAttachment` *(`assignment:delete`)*, `updateAttachmentSandboxTemplate`, `getUnlinkedAssignments` *(`assignment:link`)*, `linkAssignmentToClass` *(`assignment:link`)*, `getCourseAssignments` *(protected)* |
| `attendances` | `postAttendance` *(`attendance:create`)*, `updateAttendanceRecord` *(`attendance:create`)*, `deleteClassAttendance` *(`attendance:delete`)*, `deleteAttendanceRecord` *(`attendance:delete`)*, `getAttendanceOfAllStudents` *(`attendance:list`)*, `viewAttendanceByClassId` *(`attendance:list`)*, `getStudentAttendanceByClassId`, `getMyCourseAttendance`, `getAttendancePageData` *(protected)* |
| `bookmarks` | `toggleBookmark` *(`bookmark:toggle`)*, `getBookmark` *(`bookmark:read`)*, `getUserBookmarks` *(`bookmark:list`)* |
| `certificates` | `getStudentCertificateData` *(protected)* |
| `chat` | `getMyGroups`, `getMessages`, `getNewMessages`, `sendMessage`, `deleteMessage`, `togglePin`, `getPinnedMessages`, `getCourseGroup`, `toggleReaction`, `markRead`, `getGroupInfo`, `createGroup`, `addMembers`, `getUnreadCount`, `createOrGetDM`, `searchUsers`, `updateGroup`, `updatePostingPolicy`, `leaveGroup`, `removeMember` *(protected)* |
| `classes` | `getLatestForCourse` *(`class:read`)*, `getClassDetails` *(`class:read`)*, `getClassesByCourseId` *(`class:list`)*, `createClass` *(`class:create`)*, `updateClass` *(`class:update`)*, `getClassDeletionInfo` *(`class:delete`)*, `deleteClass` *(`class:delete`)* |
| `codingPlatforms` | `getOrgCodingProfiles`, `validatePlatformHandles`, `getPlatformScores` *(protected)* |
| `courses` | `getAllCourses`, `getEnrolledCourses`, `checkUserEnrolledCourses`, `createCourse`, `enrollStudentToCourse`, `unenrollStudentFromCourse`, `updateMentor`, `deleteCourse`, `getCourseManagementUsers`, `foldersByCourseId` *(`folder:list`)*, `getMentorStudents` *(`user:list`)*, `updateCourse` *(`course:update`)*, `getCourseByCourseId` *(`course:read`)* |
| `dashboard` | `getStudentDashboardData`, `getMentorDashboardData`, `getInstructorDashboardData`, `getCourseSelectorData` *(protected)* |
| `deviceTokens` | `register` *(protected)* |
| `doubts` | `getDoubtById` *(protected)* |
| `drive` | `getUserFiles` *(protected)* |
| `featureFlags` | `isEnabled` *(public)* |
| `fileupload` | `createFileAndGetUploadUrl` *(`file:create`)*, `getDownloadUrl` *(`file:read`)*, `archiveFile`, `markFileUploaded`, `updateAssociatingId` *(protected)* |
| `folders` | `updateFolder` *(`folder:update`)*, `deleteFolder` *(`folder:delete`)* |
| `gemini` | `validateApiKey`, `saveGeminiAccount` *(protected)* |
| `glimpse` | `getCohortReport` *(protected)* |
| `holidays` | `addHoliday` *(`holiday:create`)*, `editHolidays` *(`holiday:update`)*, `deleteHoliday` *(`holiday:delete`)* |
| `leaderboard` | `getLeaderboardData`, `getTutorLeaderboardData` *(`leaderboard:read`)* |
| `notes` | `updateNote` *(`note:update`)*, `getNote` *(`note:read`)*, `getNotes` *(`note:list`)* |
| `notifications` | `getNotifications`, `toggleNotificationAsReadStatus`, `markAllNotificationsAsRead` *(protected)* |
| `oauth` | `getAccounts`, `getFlagPayload` *(protected)* |
| `points` | `addPoints` *(`submission:evaluate`)* |
| `report` | `generateReport`, `getReportPageData` *(protected)* |
| `reviews` | `updateReview` *(protected)* |
| `sandbox` | `getSandboxPageData`, `createSandbox`, `checkReadPermission`, `checkEditPermission`, `checkVMManagePermission`, `cleanupTestSandbox`, `saveCodesandboxAccount` *(protected)* |
| `schedule` | `getScheduleData` *(protected)* |
| `search` | `globalSearch`, `getRecentItems` *(protected)* |
| `serviceConnections` | `list`, `create`, `delete`, `test` *(protected)* |
| `statistics` | `getPiechartData`, `getLinechartData`, `getBarchartData`, `getAllMentees`, `getAllMentors`, `studentBarchartData`, `studentHeatmapData`, `getStatisticsPageData` *(protected)* |
| `submissions` | `createSubmission`, `submitExternalLink`, `getSubmissionForPlayground`, `startWorkspace`, `saveSnapshot`, `submitWorkspace`, `confirmWorkspaceArtifactUpload`, `getWorkspaceArtifactDownloadUrl`, `addOverallFeedback` *(`submission:feedback`)*, `deleteSubmission` *(`submission:delete`)* |
| `superAdmin` | `dashboardStats`, `listOrganizations`, `getOrganization`, `createOrganization`, `updateOrganization`, `listUsers`, `listDomains`, `provisionSubdomain`, `addCustomDomain`, `verifyDomain`, `removeDomain` *(all `superAdmin`)* |
| `testRuns` | `runVisible`, `enqueueOfficial`, `rerunAllForAssignment`, `getForSubmission` *(protected)* |
| `users` | `getPublicProfile` *(public)*, `getAllEnrolledUsers` *(mentor)*, `createUser`, `updateUser`, `deleteUser`, `bulkUpsert`, `instructor_resetPassword`, `disableUser` *(staff)*, `hasCredentialAccount`, `updateUserProfile`, `updateUserAvatar`, `changePassword`, `getUserProfile`, `checkUserPassword`, `getUserSessions`, `deleteSession`, `getTutorActivityData`, `getTutorManageUsersData`, `setProfilePublic`, `updateProfileExtended` *(protected)* |
| `videos` | `requestUpload`, `uploadComplete`, `getStatus`, `listRuns`, `abandon`, `startMultipartUpload`, `signMultipartParts`, `completeMultipartUpload`, `abortMultipartUpload`, `retry` *(`video:retry`)*, `saveProgress` *(`video:progress`)*, `getProgress` *(`video:progress`)* |
| `vscode` | `resolveConfig` *(protected)* |
| `zoom` | `getConnectionStatus`, `getConnectUrl`, `disconnect`, `listAssignableOptions`, `createMeeting`, `listInstructorMeetings`, `updateMeeting`, `deleteMeeting`, `startMeeting`, `retryRegistrations`, `syncAttendance`, `getAttendance`, `syncRecordings`, `deleteRecording` *(staff)*; `listStudentMeetings`, `listMentorMeetings`, `getMeeting`, `joinMeeting`, `getMyAttendance`, `getRecordings`, `getMyRecordings` *(protected)* |

---

## 7. Error Code Dictionary

| HTTP | RFC 7807 `code` | tRPC Equivalent | Cause | Remediation |
| --- | --- | --- | --- | --- |
| `400` | `VALIDATION_ERROR` | `BAD_REQUEST` | Missing/invalid body, query, path ID, or `Idempotency-Key` | Fix fields listed in `errors[]` and retry. |
| `400` | `BAD_REQUEST` | `BAD_REQUEST` | Malformed JSON, cancelled meeting action, invalid Zoom/Git request | Inspect `detail`; fix state before retrying. |
| `401` | `UNAUTHORIZED` | `UNAUTHORIZED` | Missing/expired session, API key, JWT, service token, or webhook HMAC | Re-authenticate or check secret header. |
| `403` | `FORBIDDEN` | `FORBIDDEN` | Role or enrollment/assignment scope violation | Verify caller role and course/meeting membership. |
| `404` | `NOT_FOUND` | `NOT_FOUND` | Resource ID does not exist (also used for cross-tenant hiding) | Verify resource ID. |
| `409` | `CONFLICT` | `CONFLICT` | `Idempotency-Key` reused with a different request payload | Use a new unique `Idempotency-Key`. |
| `422` | `UNPROCESSABLE_ENTITY` | `PRECONDITION_FAILED` | Zoom disconnected/`reauth_required` or registration unapproved | Reconnect Zoom or retry participant registration. |
| `429` | `RATE_LIMIT_EXCEEDED` | `TOO_MANY_REQUESTS` | Exceeded per-user sliding-window request limit | Wait `Retry-After` seconds and back off. |
| `500` | `INTERNAL_SERVER_ERROR` | `INTERNAL_SERVER_ERROR` | Unexpected server error (internals redacted) | Retry with backoff; share `requestId` with support. |
