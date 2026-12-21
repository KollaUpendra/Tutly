import { createHmac } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "@tutly/db";

import {
  ZoomApiError,
  _resetRefreshLocksForTest,
  aggregateParticipantSessions,
  buildZoomRegistrantName,
  cancelZoomMeeting,
  computeAttendanceMetrics,
  consumeOAuthState,
  createZoomMeeting,
  createZoomMeetingApi,
  decryptZoomToken,
  doubleEncodeZoomUuid,
  encryptZoomToken,
  generateOAuthState,
  getMeetingRecordingsList,
  getValidZoomAccessToken,
  handleZoomWebhook,
  hashOAuthState,
  joinZoomMeeting,
  listPastMeetingParticipantsApi,
  listStudentZoomMeetings,
  resolveRecordingStreamTarget,
  retryFailedZoomRegistrations,
  startZoomMeeting,
  stripZoomTokenFromUrl,
  syncMeetingAttendance,
  syncMeetingRecordingFiles,
  syncMeetingRecordings,
  toUtcFromTimezone,
  verifyZoomWebhookSignature,
  type ZoomConfig,
} from "./index";

const TEST_KEY_HEX =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const TEST_CONFIG: ZoomConfig = {
  frontendUrl: "http://localhost:3000",
  backendUrl: "http://localhost:3000",
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:3000/api/zoom/oauth/callback",
  webhookSecretToken: "whsec_test_secret_token",
  encryptionKeyHex: TEST_KEY_HEX,
  enableAltHostForMentors: true,
  singleWordLastNameFallback: "-",
  minAttendancePercent: 75,
  recordingStorageMode: "zoom_url",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function signWebhook(rawBody: string, timestamp: string, secret: string) {
  return `v0=${createHmac("sha256", secret)
    .update(`v0:${timestamp}:${rawBody}`, "utf8")
    .digest("hex")}`;
}

async function trpcErrorCode(fn: () => Promise<unknown>) {
  try {
    await fn();
    return "NO_ERROR";
  } catch (err) {
    return err instanceof TRPCError ? err.code : `OTHER:${String(err)}`;
  }
}

beforeEach(() => {
  _resetRefreshLocksForTest();
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */
/* 1. buildZoomRegistrantName                                                 */
/* -------------------------------------------------------------------------- */
describe("buildZoomRegistrantName", () => {
  it("handles multi-word student names and normalizes whitespace", () => {
    expect(buildZoomRegistrantName("  Rahul   Kumar  Sharma ", "student")).toEqual({
      first_name: "Rahul",
      last_name: "Kumar Sharma",
      full_name: "Rahul Kumar Sharma",
    });
  });

  it("uses fallback for single-word student names", () => {
    expect(buildZoomRegistrantName("Madonna", "student", "-")).toEqual({
      first_name: "Madonna",
      last_name: "-",
      full_name: "Madonna -",
    });
    expect(buildZoomRegistrantName("Prince", "student", "Student")).toEqual({
      first_name: "Prince",
      last_name: "Student",
      full_name: "Prince Student",
    });
  });

  it("throws on empty or whitespace-only names", () => {
    expect(() => buildZoomRegistrantName("   ", "student")).toThrow();
    expect(() => buildZoomRegistrantName("", "mentor")).toThrow();
  });

  it("tags mentor with (Mentor) and truncates cleanly at 64 chars", () => {
    expect(buildZoomRegistrantName("  Ananya  Rao ", "mentor")).toEqual({
      first_name: "Ananya Rao",
      last_name: "(Mentor)",
      full_name: "Ananya Rao (Mentor)",
    });

    const longName = "A".repeat(80);
    const result = buildZoomRegistrantName(longName, "mentor");
    expect(result.first_name.length).toBeLessThanOrEqual(64);
    expect(result.last_name).toBe("(Mentor)");
    expect(result.full_name.endsWith("(Mentor)")).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. AES-256-GCM encryption                                                  */
/* -------------------------------------------------------------------------- */
describe("AES-256-GCM token encryption", () => {
  it("round-trips plaintext accurately", () => {
    const token = "zoom_access_token_super_secret_12345";
    const encrypted = encryptZoomToken(token, TEST_KEY_HEX);
    expect(encrypted).not.toContain(token);
    expect(decryptZoomToken(encrypted, TEST_KEY_HEX)).toBe(token);
  });

  it("uses a unique IV per write", () => {
    const a = encryptZoomToken("same-secret", TEST_KEY_HEX);
    const b = encryptZoomToken("same-secret", TEST_KEY_HEX);
    expect(a).not.toBe(b);
    expect(a.split(".")[0]).not.toBe(b.split(".")[0]);
  });

  it("rejects tampered ciphertext or auth tag", () => {
    const encrypted = encryptZoomToken("sensitive", TEST_KEY_HEX);
    const [iv, tag, cipher] = encrypted.split(".");
    const tamperedCipher = `${iv}.${tag}.${Buffer.from("tampered").toString("base64")}`;
    expect(() => decryptZoomToken(tamperedCipher, TEST_KEY_HEX)).toThrow();

    const badTag = `${iv}.${Buffer.alloc(16, 1).toString("base64")}.${cipher}`;
    expect(() => decryptZoomToken(badTag, TEST_KEY_HEX)).toThrow();
  });

  it("rejects invalid encryption key length", () => {
    expect(() => encryptZoomToken("x", "short")).toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* 3. OAuth state hashing, expiry, atomic consumption, replay rejection       */
/* -------------------------------------------------------------------------- */
describe("OAuth state management", () => {
  function createMockStateDb() {
    const store = new Map<
      string,
      { id: string; stateHash: string; userId: string; expiresAt: Date }
    >();
    return {
      store,
      db: {
        zoomOAuthState: {
          findUnique: async ({ where }: { where: { stateHash: string } }) => {
            for (const row of store.values()) {
              if (row.stateHash === where.stateHash) return row;
            }
            return null;
          },
          deleteMany: async ({
            where,
          }: {
            where: { id?: string; stateHash?: string; expiresAt?: { gt: Date } };
          }) => {
            let count = 0;
            for (const [key, row] of store.entries()) {
              if (where.id && row.id !== where.id) continue;
              if (where.stateHash && row.stateHash !== where.stateHash) continue;
              if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) {
                continue;
              }
              store.delete(key);
              count++;
            }
            return { count };
          },
        },
      } as unknown as Db,
    };
  }

  it("hashes state with SHA-256 and atomically consumes once (rejects replay)", async () => {
    const { rawState, stateHash } = generateOAuthState();
    expect(rawState).not.toBe(stateHash);
    expect(hashOAuthState(rawState)).toBe(stateHash);

    const { db, store } = createMockStateDb();
    store.set("s1", {
      id: "s1",
      stateHash,
      userId: "inst-1",
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(consumeOAuthState(db, rawState)).resolves.toEqual({
      userId: "inst-1",
    });
    // Replay must fail
    await expect(consumeOAuthState(db, rawState)).rejects.toThrow();
  });

  it("rejects missing and expired states", async () => {
    const { rawState, stateHash } = generateOAuthState();
    const { db, store } = createMockStateDb();
    store.set("s2", {
      id: "s2",
      stateHash,
      userId: "inst-1",
      expiresAt: new Date(Date.now() - 1000),
    });

    await expect(consumeOAuthState(db, "")).rejects.toThrow();
    await expect(consumeOAuthState(db, rawState)).rejects.toThrow(/expired/i);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Token refresh rotation, concurrent lock, invalid_grant                  */
/* -------------------------------------------------------------------------- */
describe("Token refresh service", () => {
  function makeConnectionDb(expiresAt: Date, initialRefresh = "rt-1") {
    let row = {
      id: "conn-1",
      instructorId: "inst-1",
      zoomUserId: "z-1",
      zoomEmail: "inst@example.com",
      zoomAccountType: 2,
      accessTokenEncrypted: encryptZoomToken("at-old", TEST_KEY_HEX),
      refreshTokenEncrypted: encryptZoomToken(initialRefresh, TEST_KEY_HEX),
      expiresAt,
      status: "connected" as "connected" | "disconnected" | "reauth_required",
    };

    const db = {
      zoomConnection: {
        findUnique: async () => ({ ...row }),
        update: async ({ data }: { data: Partial<typeof row> }) => {
          row = { ...row, ...data };
          return { ...row };
        },
      },
    } as unknown as Db;

    return { db, getRow: () => row };
  }

  it("coalesces 5 concurrent refresh calls into exactly 1 refresh and rotates refresh token", async () => {
    const { db, getRow } = makeConnectionDb(new Date(Date.now() + 10_000));
    const refreshFn = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return {
        access_token: "at-new",
        refresh_token: "rt-rotated",
        expires_in: 3600,
        token_type: "bearer",
      };
    });

    const results = await Promise.all([
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
    ]);

    expect(refreshFn).toHaveBeenCalledTimes(1);
    expect(results).toEqual(["at-new", "at-new", "at-new", "at-new", "at-new"]);
    expect(decryptZoomToken(getRow().refreshTokenEncrypted, TEST_KEY_HEX)).toBe(
      "rt-rotated",
    );
  });

  it("marks status as reauth_required on invalid_grant", async () => {
    const { db, getRow } = makeConnectionDb(new Date(Date.now() - 5000));
    const refreshFn = vi.fn(async () => {
      throw new ZoomApiError("invalid_grant", {
        status: 400,
        rawBody: { error: "invalid_grant", reason: "Invalid refresh token" },
      });
    });

    await expect(
      getValidZoomAccessToken(db, "inst-1", { config: TEST_CONFIG, refreshFn }),
    ).rejects.toThrow(/reconnect/i);

    expect(getRow().status).toBe("reauth_required");
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Meeting creation: IST->UTC, String ID, 1114/1115 fallback, retry        */
/* -------------------------------------------------------------------------- */
describe("Meeting creation and fallbacks", () => {
  it("converts IST local datetime to UTC accurately", () => {
    const utc = toUtcFromTimezone("2026-06-15T18:30", "Asia/Kolkata");
    expect(utc.toISOString()).toBe("2026-06-15T13:00:00.000Z");
  });

  it("retries without alternative_hosts on Zoom error 1114 and returns a warning", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fetchFn = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(body);
      if (calls.length === 1) {
        return jsonResponse(
          { code: 1114, message: "Alternative host user is invalid" },
          400,
        );
      }
      return jsonResponse({
        id: 98765432101,
        uuid: "abc//def==",
        topic: "Live Class",
        join_url: "https://zoom.us/j/98765432101",
      });
    }) as unknown as typeof fetch;

    const res = await createZoomMeetingApi(
      "token",
      {
        topic: "Live Class",
        startTimeIso: "2026-06-15T13:00:00Z",
        duration: 60,
        timezone: "Asia/Kolkata",
        autoRecording: "cloud",
        alternativeHosts: ["mentor@example.com"],
      },
      fetchFn,
    );

    expect(calls.length).toBe(2);
    expect((calls[0]?.settings as Record<string, unknown>).alternative_hosts).toBe(
      "mentor@example.com",
    );
    expect(
      (calls[1]?.settings as Record<string, unknown>).alternative_hosts,
    ).toBeUndefined();
    expect(res.warnings.length).toBe(1);
    expect(String(res.meeting.id)).toBe("98765432101");
  });

  it("stores zoomMeetingId as String, handles partial registration failure, and retries failed", async () => {
    const regs = new Map<string, Record<string, unknown>>();
    let savedMeeting: Record<string, unknown> | null = null;
    let shouldFailSecondStudent = true;

    const users = [
      { id: "stu-1", name: "Alice Rao", username: "ALICE", email: "alice@ex.com" },
      { id: "stu-2", name: "Bob", username: "BOB", email: "bob@ex.com" },
      { id: "men-1", name: "Priya", username: "PRIYA", email: "priya@ex.com" },
    ];

    const db = {
      groupMember: { findMany: async () => [] },
      enrolledUsers: { findMany: async () => [] },
      user: { findMany: async () => users },
      zoomMeeting: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          savedMeeting = { id: "m-1", ...data };
          return savedMeeting;
        },
        findUnique: async () => savedMeeting,
      },
      zoomMeetingRegistration: {
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { meetingId_userId: { meetingId: string; userId: string } };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const key = `${where.meetingId_userId.meetingId}:${where.meetingId_userId.userId}`;
          const prev = regs.get(key);
          const next = prev ? { ...prev, ...update } : { id: key, ...create };
          regs.set(key, next);
          return next;
        },
        findMany: async () => {
          const failed: Array<Record<string, unknown>> = [];
          for (const r of regs.values()) {
            if (r.registrationStatus === "failed") {
              const user = users.find((u) => u.id === r.userId);
              failed.push({ ...r, user });
            }
          }
          return failed;
        },
      },
    } as unknown as Db;

    const fetchFn = vi.fn(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/users/me/meetings")) {
        return jsonResponse({
          id: 123456789012,
          uuid: "uuid-1",
          topic: "DSA Live",
          join_url: "https://zoom.us/j/123456789012",
          password: "secret-password",
        });
      }
      if (urlStr.includes("/registrants")) {
        const body = JSON.parse(String(init?.body)) as {
          email: string;
          first_name: string;
          last_name: string;
        };
        if (body.email === "bob@ex.com" && shouldFailSecondStudent) {
          return jsonResponse({ message: "Temporary Zoom error" }, 500);
        }
        return jsonResponse({
          registrant_id: `reg_${body.email}`,
          join_url: `https://zoom.us/w/123456789012?tk=${body.email}`,
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const created = await createZoomMeeting(
      db,
      { id: "inst-1", role: "INSTRUCTOR" },
      {
        title: "DSA Live",
        startTime: "2026-06-15T18:30",
        duration: 60,
        timezone: "Asia/Kolkata",
        studentIds: ["stu-1", "stu-2"],
        mentorIds: ["men-1"],
      },
      {
        config: TEST_CONFIG,
        fetchFn,
        getAccessToken: async () => "valid-token",
      },
    );

    expect(typeof created.meeting.zoomMeetingId).toBe("string");
    expect(created.meeting.zoomMeetingId).toBe("123456789012");
    expect(created.registrationSummary).toEqual({ approved: 2, failed: 1 });
    expect(regs.get("m-1:men-1")?.zoomRegisteredName).toBe("Priya (Mentor)");
    expect(regs.get("m-1:stu-2")?.registrationStatus).toBe("failed");

    // Retry failed registrations
    shouldFailSecondStudent = false;
    const retried = await retryFailedZoomRegistrations(
      db,
      { id: "inst-1" },
      "m-1",
      {
        config: TEST_CONFIG,
        fetchFn,
        getAccessToken: async () => "valid-token",
      },
    );
    expect(retried).toEqual({ approved: 1, failed: 0 });
    expect(regs.get("m-1:stu-2")?.registrationStatus).toBe("approved");
  });
});

/* -------------------------------------------------------------------------- */
/* 6. Role isolation, security, fresh start_url, cancelled meeting /join      */
/* -------------------------------------------------------------------------- */
describe("Role isolation and security", () => {
  it("never leaks password, start_url, tokens, or other users' join_url to students", async () => {
    const db = {
      zoomMeeting: {
        findMany: async () => [
          {
            id: "m-1",
            title: "Session 1",
            description: "Intro",
            zoomMeetingId: "999",
            startTime: new Date(),
            duration: 60,
            timezone: "Asia/Kolkata",
            status: "scheduled",
            password: "TOP_SECRET_PASSWORD",
            zoomJoinUrl: "https://zoom.us/j/999",
            instructor: { name: "Prof X", username: "PROFX" },
            registrations: [
              {
                registrationStatus: "approved",
                zoomRegisteredName: "Alice Rao",
              },
            ],
            attendances: [],
            _count: { recordings: 0 },
          },
        ],
      },
    } as unknown as Db;

    const list = await listStudentZoomMeetings(db, "stu-1");
    expect(list.length).toBe(1);
    const serialized = JSON.stringify(list);
    expect(serialized).not.toContain("TOP_SECRET_PASSWORD");
    expect(serialized).not.toContain("start_url");
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("download_token");
  });

  it("blocks unassigned users with FORBIDDEN and rejects cancelled meetings on /join", async () => {
    const activeMeeting = {
      id: "m-active",
      status: "scheduled",
      studentIds: ["stu-1"],
      mentorIds: [],
      registrations: [
        {
          participantRole: "student",
          zoomJoinUrl: "https://zoom.us/w/999?tk=alice",
          registrationStatus: "approved",
        },
      ],
    };
    const cancelledMeeting = { ...activeMeeting, id: "m-cancel", status: "cancelled" };

    const db = {
      zoomMeeting: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === "m-active" ? activeMeeting : cancelledMeeting,
      },
    } as unknown as Db;

    // Unassigned student -> FORBIDDEN
    expect(
      await trpcErrorCode(() =>
        joinZoomMeeting(db, { id: "stu-other" }, "m-active"),
      ),
    ).toBe("FORBIDDEN");

    // Assigned student -> unique joinUrl without ?uname=
    const joined = await joinZoomMeeting(db, { id: "stu-1" }, "m-active");
    expect(joined.joinUrl).toBe("https://zoom.us/w/999?tk=alice");
    expect(joined.joinUrl).not.toContain("uname=");

    // Cancelled meeting -> BAD_REQUEST
    expect(
      await trpcErrorCode(() =>
        joinZoomMeeting(db, { id: "stu-1" }, "m-cancel"),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("always fetches a fresh start_url from GET /v2/meetings/{id} and rejects other instructors", async () => {
    let callCount = 0;
    const db = {
      zoomMeeting: {
        findUnique: async () => ({
          id: "m-1",
          instructorId: "inst-1",
          zoomMeetingId: "555666",
          status: "scheduled",
        }),
        update: async () => ({}),
      },
    } as unknown as Db;

    const fetchFn = vi.fn(async () => {
      callCount++;
      return jsonResponse({
        id: "555666",
        start_url: `https://zoom.us/s/555666?zak=fresh_${callCount}`,
      });
    }) as unknown as typeof fetch;

    expect(
      await trpcErrorCode(() =>
        startZoomMeeting(db, { id: "inst-other" }, "m-1", { fetchFn }),
      ),
    ).toBe("FORBIDDEN");

    const s1 = await startZoomMeeting(db, { id: "inst-1" }, "m-1", {
      fetchFn,
      getAccessToken: async () => "tok",
    });
    const s2 = await startZoomMeeting(db, { id: "inst-1" }, "m-1", {
      fetchFn,
      getAccessToken: async () => "tok",
    });
    expect(s1.startUrl).toContain("fresh_1");
    expect(s2.startUrl).toContain("fresh_2");

    expect(
      await trpcErrorCode(() =>
        cancelZoomMeeting(db, { id: "inst-other" }, "m-1", { fetchFn }),
      ),
    ).toBe("FORBIDDEN");
  });
});

/* -------------------------------------------------------------------------- */
/* 7. Webhook HMAC verification, CRC validation, idempotency                  */
/* -------------------------------------------------------------------------- */
describe("Zoom webhooks", () => {
  it("verifies HMAC signature, rejects tampered and stale (>5m) requests", () => {
    const nowMs = Date.now();
    const ts = String(Math.floor(nowMs / 1000));
    const body = JSON.stringify({ event: "meeting.ended" });
    const sig = signWebhook(body, ts, TEST_CONFIG.webhookSecretToken);

    expect(
      verifyZoomWebhookSignature({
        rawBody: body,
        timestampHeader: ts,
        signatureHeader: sig,
        webhookSecretToken: TEST_CONFIG.webhookSecretToken,
        nowMs,
      }).valid,
    ).toBe(true);

    // Tampered body
    expect(
      verifyZoomWebhookSignature({
        rawBody: `${body} `,
        timestampHeader: ts,
        signatureHeader: sig,
        webhookSecretToken: TEST_CONFIG.webhookSecretToken,
        nowMs,
      }).valid,
    ).toBe(false);

    // Stale > 300s
    const oldTs = String(Math.floor(nowMs / 1000) - 301);
    expect(
      verifyZoomWebhookSignature({
        rawBody: body,
        timestampHeader: oldTs,
        signatureHeader: signWebhook(body, oldTs, TEST_CONFIG.webhookSecretToken),
        webhookSecretToken: TEST_CONFIG.webhookSecretToken,
        nowMs,
      }).valid,
    ).toBe(false);
  });

  it("handles endpoint.url_validation CRC and deduplicates duplicate webhook events", async () => {
    const seen = new Set<string>();
    const db = {
      zoomWebhookEvent: {
        findUnique: async ({ where }: { where: { eventKey: string } }) =>
          seen.has(where.eventKey) ? { id: "evt-1" } : null,
        create: async ({ data }: { data: { eventKey: string } }) => {
          seen.add(data.eventKey);
          return { id: "evt-1" };
        },
      },
      zoomMeeting: {
        findFirst: async () => null,
      },
    } as unknown as Db;

    const nowMs = Date.now();
    const ts = String(Math.floor(nowMs / 1000));

    // URL validation challenge
    const validationBody = JSON.stringify({
      event: "endpoint.url_validation",
      payload: { plainToken: "hello_zoom" },
    });
    const valRes = await handleZoomWebhook(
      db,
      {
        rawBody: validationBody,
        timestampHeader: ts,
        signatureHeader: signWebhook(
          validationBody,
          ts,
          TEST_CONFIG.webhookSecretToken,
        ),
      },
      { config: TEST_CONFIG, now: () => new Date(nowMs) },
    );
    expect(valRes.status).toBe(200);
    expect(valRes.body).toEqual({
      plainToken: "hello_zoom",
      encryptedToken: createHmac("sha256", TEST_CONFIG.webhookSecretToken)
        .update("hello_zoom")
        .digest("hex"),
    });

    // Duplicate event idempotency
    const eventBody = JSON.stringify({
      event: "meeting.ended",
      event_ts: 1700000000,
      payload: { object: { id: "123", uuid: "u-123" } },
    });
    const eventSig = signWebhook(
      eventBody,
      ts,
      TEST_CONFIG.webhookSecretToken,
    );

    const first = await handleZoomWebhook(
      db,
      { rawBody: eventBody, timestampHeader: ts, signatureHeader: eventSig },
      { config: TEST_CONFIG, now: () => new Date(nowMs) },
    );
    const second = await handleZoomWebhook(
      db,
      { rawBody: eventBody, timestampHeader: ts, signatureHeader: eventSig },
      { config: TEST_CONFIG, now: () => new Date(nowMs) },
    );

    expect(first).toEqual({ status: 200, body: { ok: true } });
    expect(second).toEqual({
      status: 200,
      body: { ok: true, duplicate: true },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 8. Auto Attendance Sync                                                    */
/* -------------------------------------------------------------------------- */
describe("Auto Attendance sync", () => {
  it("double-encodes UUIDs containing / or //", () => {
    expect(doubleEncodeZoomUuid("/abc/def==")).toBe(
      encodeURIComponent(encodeURIComponent("/abc/def==")),
    );
    expect(doubleEncodeZoomUuid("abc//def")).toBe(
      encodeURIComponent(encodeURIComponent("abc//def")),
    );
    expect(doubleEncodeZoomUuid("plainUuid123")).toBe("plainUuid123");
  });

  it("fetches all pages following next_page_token", async () => {
    const requestedUrls: string[] = [];
    const fetchFn = vi.fn(async (url) => {
      requestedUrls.push(String(url));
      if (requestedUrls.length === 1) {
        return jsonResponse({
          participants: [{ name: "A", duration: 600 }],
          next_page_token: "PAGE_2",
        });
      }
      return jsonResponse({
        participants: [{ name: "B", duration: 1200 }],
      });
    }) as unknown as typeof fetch;

    const list = await listPastMeetingParticipantsApi(
      "tok",
      "/uuid//1",
      fetchFn,
    );
    expect(list).toHaveLength(2);
    expect(requestedUrls[0]).toContain(
      encodeURIComponent(encodeURIComponent("/uuid//1")),
    );
    expect(requestedUrls[1]).toContain("next_page_token=PAGE_2");
  });

  it("sums multiple join/leave sessions and matches by registrant_id -> registered_name -> email", () => {
    const { matched, unmatched } = aggregateParticipantSessions(
      [
        // Host entry ignored
        { name: "Host Prof", user_email: "host@ex.com", duration: 3600 },
        // Student 1 disconnected and rejoined twice -> 10m + 20m + 20m = 50m
        {
          registrant_id: "reg-1",
          name: "Random Personal Account",
          duration: 600,
          join_time: "2026-06-15T13:00:00Z",
          leave_time: "2026-06-15T13:10:00Z",
        },
        {
          registrant_id: "reg-1",
          name: "Random Personal Account",
          duration: 1200,
          join_time: "2026-06-15T13:15:00Z",
          leave_time: "2026-06-15T13:35:00Z",
        },
        {
          registrant_id: "reg-1",
          name: "Random Personal Account",
          duration: 1200,
          join_time: "2026-06-15T13:40:00Z",
          leave_time: "2026-06-15T14:00:00Z",
        },
        // Mentor matched by normalized registered name
        { name: "  Priya  (Mentor) ", duration: 3000 },
        // Student 2 matched by email fallback
        { name: "Different Name", user_email: "BOB@EX.COM", duration: 1800 },
        // Unmatched guest
        { name: "Mystery Guest", user_email: "guest@ex.com", duration: 300 },
      ],
      {
        hostEmail: "host@ex.com",
        registrations: [
          {
            userId: "stu-1",
            participantRole: "student",
            zoomRegistrantId: "reg-1",
            zoomRegisteredName: "Alice Rao",
            email: "alice@ex.com",
          },
          {
            userId: "men-1",
            participantRole: "mentor",
            zoomRegistrantId: "reg-m1",
            zoomRegisteredName: "Priya (Mentor)",
            email: "priya@ex.com",
          },
          {
            userId: "stu-2",
            participantRole: "student",
            zoomRegistrantId: "reg-2",
            zoomRegisteredName: "Bob Singh",
            email: "bob@ex.com",
          },
        ],
      },
    );

    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]?.name).toBe("Mystery Guest");

    const stu1 = matched.find((m) => m.userId === "stu-1");
    expect(stu1?.matchedBy).toBe("registrant_id");
    expect(stu1?.aggregate.sessionCount).toBe(3);
    expect(stu1?.aggregate.totalDurationSeconds).toBe(3000);
    expect(stu1?.aggregate.totalDurationMinutes).toBe(50);

    const men1 = matched.find((m) => m.userId === "men-1");
    expect(men1?.matchedBy).toBe("registered_name");

    const stu2 = matched.find((m) => m.userId === "stu-2");
    expect(stu2?.matchedBy).toBe("email");
    expect(stu2?.aggregate.totalDurationMinutes).toBe(30);
  });

  it("computes present/partial/absent thresholds accurately", () => {
    expect(computeAttendanceMetrics(2700, 60, 75)).toEqual({
      totalDurationMinutes: 45,
      attendancePercent: 75,
      status: "present",
    });
    expect(computeAttendanceMetrics(1800, 60, 75)).toEqual({
      totalDurationMinutes: 30,
      attendancePercent: 50,
      status: "partial",
    });
    expect(computeAttendanceMetrics(0, 60, 75)).toEqual({
      totalDurationMinutes: 0,
      attendancePercent: 0,
      status: "absent",
    });
  });

  it("syncs end-to-end attendance including absent users and preserving manual overrides", async () => {
    const attendanceMap = new Map<string, Record<string, unknown>>();
    // Pre-existing manual override for stu-absent
    attendanceMap.set("m-1:stu-manual", {
      id: "att-manual",
      meetingId: "m-1",
      userId: "stu-manual",
      source: "manual",
      status: "present",
    });

    const db = {
      zoomMeeting: {
        findUnique: async () => ({
          id: "m-1",
          instructorId: "inst-1",
          zoomMeetingId: "123",
          zoomMeetingUuid: "/abc//def",
          duration: 60,
          actualStartTime: null,
          actualEndTime: null,
          actualDurationMinutes: null,
          status: "ended",
          studentIds: ["stu-1", "stu-absent", "stu-manual"],
          mentorIds: [],
          instructor: { id: "inst-1", email: "host@ex.com", name: "Host" },
          registrations: [
            {
              userId: "stu-1",
              participantRole: "student",
              zoomRegistrantId: "reg-1",
              zoomRegisteredName: "Alice Rao",
              user: { id: "stu-1", email: "alice@ex.com", name: "Alice", username: "ALICE" },
            },
          ],
        }),
        update: async () => ({}),
      },
      zoomConnection: {
        findUnique: async () => ({ zoomEmail: "host@ex.com" }),
      },
      zoomMeetingAttendance: {
        findUnique: async ({
          where,
        }: {
          where: { meetingId_userId: { meetingId: string; userId: string } };
        }) =>
          attendanceMap.get(
            `${where.meetingId_userId.meetingId}:${where.meetingId_userId.userId}`,
          ) ?? null,
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { meetingId_userId: { meetingId: string; userId: string } };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const k = `${where.meetingId_userId.meetingId}:${where.meetingId_userId.userId}`;
          const prev = attendanceMap.get(k);
          const next = prev ? { ...prev, ...update } : create;
          attendanceMap.set(k, next);
          return next;
        },
        deleteMany: async () => ({ count: 0 }),
        create: async ({ data }: { data: Record<string, unknown> }) => data,
      },
    } as unknown as Db;

    const fetchFn = vi.fn(async (url) => {
      const s = String(url);
      if (s.includes("/participants")) {
        return jsonResponse({
          participants: [
            { registrant_id: "reg-1", name: "Alice", duration: 3000 },
          ],
        });
      }
      return jsonResponse({
        uuid: "/abc//def",
        id: 123,
        duration: 60,
        start_time: "2026-06-15T13:00:00Z",
        end_time: "2026-06-15T14:00:00Z",
      });
    }) as unknown as typeof fetch;

    const res = await syncMeetingAttendance(db, "m-1", {
      config: TEST_CONFIG,
      fetchFn,
      getAccessToken: async () => "tok",
    });

    expect(res.syncedCount).toBe(1);
    expect(res.absentCount).toBe(2);
    expect(attendanceMap.get("m-1:stu-1")?.status).toBe("present");
    expect(attendanceMap.get("m-1:stu-1")?.totalDurationMinutes).toBe(50);
    expect(attendanceMap.get("m-1:stu-absent")?.status).toBe("absent");
    // Manual override preserved!
    expect(attendanceMap.get("m-1:stu-manual")?.source).toBe("manual");
    expect(attendanceMap.get("m-1:stu-manual")?.status).toBe("present");
  });
});

/* -------------------------------------------------------------------------- */
/* 9. Auto Cloud Recording sync & access control                              */
/* -------------------------------------------------------------------------- */
describe("Auto Cloud Recording sync", () => {
  it("strips access_token / download_token from URLs", () => {
    const cleaned = stripZoomTokenFromUrl(
      "https://zoom.us/rec/download/abc?download_token=secret&access_token=tok&keep=1",
    );
    expect(cleaned).toBe("https://zoom.us/rec/download/abc?keep=1");
  });

  it("is idempotent on duplicate recording_files and never leaks download_token", async () => {
    const recs = new Map<string, Record<string, unknown>>();
    const db = {
      zoomMeeting: {
        findUnique: async () => ({
          id: "m-1",
          title: "Live Class",
          instructorId: "inst-1",
          zoomMeetingId: "123",
          zoomMeetingUuid: "u-1",
          studentIds: ["stu-1"],
          mentorIds: [],
        }),
        update: async () => ({}),
      },
      zoomMeetingRecording: {
        findUnique: async ({
          where,
        }: {
          where: { zoomRecordingId?: string; id?: string };
        }) => {
          if (where.zoomRecordingId) return recs.get(where.zoomRecordingId) ?? null;
          for (const r of recs.values()) {
            if (r.id === where.id) return r;
          }
          return null;
        },
        findMany: async () => [...recs.values()],
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { zoomRecordingId: string };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const prev = recs.get(where.zoomRecordingId);
          const next = prev
            ? { ...prev, ...update }
            : { id: `db_${where.zoomRecordingId}`, createdAt: new Date(), ...create };
          recs.set(where.zoomRecordingId, next);
          return next;
        },
      },
    } as unknown as Db;

    const files = [
      {
        id: "zoom-rec-1",
        file_type: "MP4",
        recording_type: "shared_screen_with_speaker_view",
        file_size: 1024000,
        play_url: "https://zoom.us/rec/play/1?download_token=LEAKED",
        download_url: "https://zoom.us/rec/download/1?access_token=LEAKED",
      },
    ];

    await syncMeetingRecordingFiles(
      db,
      { meetingId: "m-1", zoomMeetingUuid: "u-1", recordingFiles: files },
      { config: TEST_CONFIG },
    );
    await syncMeetingRecordingFiles(
      db,
      { meetingId: "m-1", zoomMeetingUuid: "u-1", recordingFiles: files },
      { config: TEST_CONFIG },
    );

    expect(recs.size).toBe(1);
    const saved = recs.get("zoom-rec-1")!;
    expect(String(saved.playUrl)).not.toContain("LEAKED");
    expect(String(saved.downloadUrl)).not.toContain("LEAKED");

    // Assigned student gets sanitized recording pointing to backend stream endpoint
    const list = await getMeetingRecordingsList(db, { id: "stu-1" }, "m-1");
    expect(list).toHaveLength(1);
    expect(list[0]?.streamUrl).toBe("/api/zoom/recordings/db_zoom-rec-1/stream");
    expect(JSON.stringify(list)).not.toContain("LEAKED");
    expect(JSON.stringify(list)).not.toContain("downloadUrl");

    // Unassigned student gets FORBIDDEN
    expect(
      await trpcErrorCode(() =>
        getMeetingRecordingsList(db, { id: "stu-other" }, "m-1"),
      ),
    ).toBe("FORBIDDEN");
  });

  it("supports API fallback sync and download_to_storage streaming mode", async () => {
    const uploadStreamFn = vi.fn(async () => ({
      storageKey: "zoom-recordings/m-1/zoom-rec-2.mp4",
      totalBytes: 12,
    }));
    const recs = new Map<string, Record<string, unknown>>();
    const db = {
      zoomMeeting: {
        findUnique: async () => ({
          id: "m-1",
          title: "Cloud Class",
          instructorId: "inst-1",
          zoomMeetingId: "123",
          zoomMeetingUuid: "u-2",
        }),
        update: async () => ({}),
      },
      zoomMeetingRecording: {
        findUnique: async () => null,
        upsert: async ({
          where,
          create,
        }: {
          where: { zoomRecordingId: string };
          create: Record<string, unknown>;
        }) => {
          const row = { id: "rec-db-2", ...create };
          recs.set(where.zoomRecordingId, row);
          return row;
        },
      },
    } as unknown as Db;

    const fetchFn = vi.fn(async (url) => {
      if (String(url).includes("/recordings")) {
        return jsonResponse({
          uuid: "u-2",
          recording_files: [
            {
              id: "zoom-rec-2",
              file_type: "MP4",
              download_url: "https://zoom.us/rec/download/2",
            },
          ],
        });
      }
      return new Response("fake-mp4-bytes", { status: 200 });
    }) as unknown as typeof fetch;

    const res = await syncMeetingRecordings(db, "m-1", {
      config: { ...TEST_CONFIG, recordingStorageMode: "download_to_storage" },
      fetchFn,
      uploadStreamFn,
      getAccessToken: async () => "inst-token",
    });

    expect(res).toEqual({ syncedCount: 1, failedCount: 0 });
    expect(uploadStreamFn).toHaveBeenCalledTimes(1);
    expect(recs.get("zoom-rec-2")?.storageMode).toBe("stored_file");
    expect(recs.get("zoom-rec-2")?.storageKey).toBe(
      "zoom-recordings/m-1/zoom-rec-2.mp4",
    );
  });

  it("blocks unassigned users from streaming a recording", async () => {
    const db = {
      zoomMeetingRecording: {
        findUnique: async () => ({
          id: "rec-1",
          instructorId: "inst-1",
          storageMode: "zoom_url",
          storageKey: null,
          downloadUrl: "https://zoom.us/rec/download/1",
          playUrl: null,
          fileType: "MP4",
          meeting: {
            instructorId: "inst-1",
            studentIds: ["stu-1"],
            mentorIds: [],
          },
        }),
      },
    } as unknown as Db;

    expect(
      await trpcErrorCode(() =>
        resolveRecordingStreamTarget(db, { id: "stu-other" }, "rec-1"),
      ),
    ).toBe("FORBIDDEN");

    const allowed = await resolveRecordingStreamTarget(
      db,
      { id: "stu-1" },
      "rec-1",
      { getAccessToken: async () => "server-only-token" },
    );
    expect(allowed.mode).toBe("proxy");
    if (allowed.mode === "proxy") {
      expect(allowed.headers.Authorization).toBe("Bearer server-only-token");
    }
  });
});
