import { TRPCError } from "@trpc/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  resolveSession: vi.fn(),
}));

vi.mock("@tutly/auth/api-key-session", () => ({
  resolveSession: mocks.resolveSession,
}));
vi.mock("@tutly/db", () => ({ db: {} }));
vi.mock("@/server/auth", () => ({ auth: {} }));
vi.mock("@tutly/logger", () => ({
  createLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  ApiHttpError,
  PROBLEM_JSON_CONTENT_TYPE,
  _resetIdempotencyStoreForTest,
  _resetRateLimitBucketsForTest,
  checkRateLimit,
  executeWithIdempotency,
  getOrCreateRequestId,
  mapErrorToProblem,
  paginateArray,
  parseJsonBody,
  parsePathId,
  parseQueryParams,
  successResponse,
  validateIdempotencyKey,
  withV1Auth,
} from "./v1";

beforeEach(() => {
  _resetRateLimitBucketsForTest();
  _resetIdempotencyStoreForTest();
  mocks.resolveSession.mockReset();
});

describe("requestId propagation", () => {
  it("preserves a valid incoming X-Request-Id header", () => {
    const req = new Request("http://localhost:3000/api/v1/zoom/meetings", {
      headers: { "x-request-id": "req_trace_12345" },
    });
    expect(getOrCreateRequestId(req)).toBe("req_trace_12345");
  });

  it("generates a UUID when missing or containing unsafe characters", () => {
    const missing = getOrCreateRequestId(
      new Request("http://localhost:3000/api/v1/zoom/meetings"),
    );
    expect(missing).toMatch(/^[0-9a-f-]{36}$/);

    const unsafe = getOrCreateRequestId(
      new Request("http://localhost:3000/api/v1/zoom/meetings", {
        headers: { "x-request-id": "bad id with spaces!" },
      }),
    );
    expect(unsafe).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("strict request validation", () => {
  it("validates JSON body and returns field-level errors on failure", async () => {
    const schema = z.object({
      title: z.string().min(1),
      duration: z.number().int().min(5).max(1440),
    });

    const badReq = new Request("http://localhost:3000/api/v1/zoom/meetings", {
      method: "POST",
      body: JSON.stringify({ title: "", duration: 2 }),
    });

    await expect(parseJsonBody(badReq, schema)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    const malformedReq = new Request(
      "http://localhost:3000/api/v1/zoom/meetings",
      { method: "POST", body: "{not-json" },
    );
    await expect(parseJsonBody(malformedReq, schema)).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
    });

    const goodReq = new Request("http://localhost:3000/api/v1/zoom/meetings", {
      method: "POST",
      body: JSON.stringify({ title: "Live Session", duration: 60 }),
    });
    const parsed = await parseJsonBody(goodReq, schema);
    expect(parsed.data).toEqual({ title: "Live Session", duration: 60 });
  });

  it("validates query params and path IDs", () => {
    const qSchema = z.object({
      page: z.coerce.number().int().min(1),
      status: z.enum(["scheduled", "cancelled"]),
    });
    expect(
      parseQueryParams(
        new URLSearchParams("page=2&status=scheduled"),
        qSchema,
      ),
    ).toEqual({ page: 2, status: "scheduled" });

    expect(() =>
      parseQueryParams(new URLSearchParams("page=0&status=bad"), qSchema),
    ).toThrow(ApiHttpError);

    expect(parsePathId("meeting_123-abc", "id")).toBe("meeting_123-abc");
    expect(() => parsePathId("../etc/passwd", "id")).toThrow(ApiHttpError);
  });
});

describe("RFC 7807 Problem Details mapping", () => {
  it.each([
    ["BAD_REQUEST", 400, "BAD_REQUEST"],
    ["UNAUTHORIZED", 401, "UNAUTHORIZED"],
    ["FORBIDDEN", 403, "FORBIDDEN"],
    ["NOT_FOUND", 404, "NOT_FOUND"],
    ["CONFLICT", 409, "CONFLICT"],
    ["PRECONDITION_FAILED", 422, "UNPROCESSABLE_ENTITY"],
    ["TOO_MANY_REQUESTS", 429, "RATE_LIMIT_EXCEEDED"],
  ] as const)("maps TRPCError %s -> HTTP %i", async (trpcCode, status, code) => {
    const res = mapErrorToProblem(
      new TRPCError({ code: trpcCode, message: "msg" }),
      "/api/v1/zoom/meetings",
      "req-1",
    );
    expect(res.status).toBe(status);
    expect(res.headers.get("Content-Type")).toContain(PROBLEM_JSON_CONTENT_TYPE);
    const body = await res.json();
    expect(body.code).toBe(code);
    expect(body.requestId).toBe("req-1");
  });

  it("redacts unknown internal errors and stack traces on 500", async () => {
    const res = mapErrorToProblem(
      new Error("FATAL: password authentication failed for postgres://secret"),
      "/api/v1/zoom/meetings",
      "req-500",
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("INTERNAL_SERVER_ERROR");
    expect(JSON.stringify(body)).not.toContain("postgres://secret");
    expect(JSON.stringify(body)).not.toContain("password");
  });
});

describe("pagination", () => {
  it("computes slice and meta accurately", () => {
    const items = Array.from({ length: 25 }, (_, i) => i + 1);
    const page1 = paginateArray(items, 1, 10);
    expect(page1.items).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(page1.meta).toEqual({
      page: 1,
      limit: 10,
      total: 25,
      totalPages: 3,
      hasNext: true,
      hasPrev: false,
    });

    const page3 = paginateArray(items, 3, 10);
    expect(page3.items).toEqual([21, 22, 23, 24, 25]);
    expect(page3.meta.hasNext).toBe(false);
    expect(page3.meta.hasPrev).toBe(true);
  });
});

describe("rate limiting", () => {
  it("allows up to limit, returns 429 metadata over limit, and resets after window", () => {
    const cfg = { limit: 2, windowMs: 60_000 };
    const t0 = 1_700_000_000_000;

    expect(checkRateLimit("u1:/api/v1/zoom", cfg, t0).allowed).toBe(true);
    expect(checkRateLimit("u1:/api/v1/zoom", cfg, t0 + 1000).allowed).toBe(true);

    const blocked = checkRateLimit("u1:/api/v1/zoom", cfg, t0 + 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(blocked.headers["Retry-After"]).toBeDefined();

    // After window passes, requests succeed again
    expect(checkRateLimit("u1:/api/v1/zoom", cfg, t0 + 61_000).allowed).toBe(true);
  });
});

describe("idempotency keys", () => {
  it("replays cached response on identical retry and throws 409 on payload mismatch", async () => {
    const exec = vi.fn(async () => ({ status: 201, data: { id: "m-1" } }));
    const key = validateIdempotencyKey("idem_key_12345");

    const first = await executeWithIdempotency({
      userId: "u1",
      method: "POST",
      pathname: "/api/v1/zoom/meetings",
      idempotencyKey: key,
      rawPayload: '{"title":"A"}',
      execute: exec,
    });
    expect(first).toEqual({ status: 201, data: { id: "m-1" }, replayed: false });

    const replay = await executeWithIdempotency({
      userId: "u1",
      method: "POST",
      pathname: "/api/v1/zoom/meetings",
      idempotencyKey: key,
      rawPayload: '{"title":"A"}',
      execute: exec,
    });
    expect(replay).toEqual({ status: 201, data: { id: "m-1" }, replayed: true });
    expect(exec).toHaveBeenCalledTimes(1);

    await expect(
      executeWithIdempotency({
        userId: "u1",
        method: "POST",
        pathname: "/api/v1/zoom/meetings",
        idempotencyKey: key,
        rawPayload: '{"title":"DIFFERENT"}',
        execute: exec,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("rejects malformed Idempotency-Key values", () => {
    expect(() => validateIdempotencyKey("short")).toThrow(ApiHttpError);
    expect(validateIdempotencyKey(null)).toBeNull();
  });
});

describe("withV1Auth integration", () => {
  it("returns 401 when unauthenticated", async () => {
    mocks.resolveSession.mockResolvedValue({
      user: null,
      session: null,
      authMethod: "session",
    });

    const handler = withV1Auth(async (ctx) => successResponse({ ok: true }, ctx));
    const res = await handler(
      new NextRequest("http://localhost:3000/api/v1/zoom/meetings"),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    const body = await res.json();
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("returns 403 when a student calls a staff-only endpoint", async () => {
    mocks.resolveSession.mockResolvedValue({
      user: { id: "stu-1", role: "STUDENT" },
      session: {},
      authMethod: "api-key",
    });

    const handler = withV1Auth(
      async (ctx) => successResponse({ ok: true }, ctx),
      { requireStaff: true },
    );
    const res = await handler(
      new NextRequest("http://localhost:3000/api/v1/zoom/status"),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("FORBIDDEN");
  });

  it("returns 429 when rate limit is exceeded and 200 on happy path", async () => {
    mocks.resolveSession.mockResolvedValue({
      user: { id: "inst-1", role: "INSTRUCTOR" },
      session: {},
      authMethod: "api-key",
    });

    const handler = withV1Auth(
      async (ctx) => successResponse({ ok: true }, ctx),
      { requireStaff: true, rateLimit: { limit: 1, windowMs: 60_000 } },
    );

    const okRes = await handler(
      new NextRequest("http://localhost:3000/api/v1/zoom/status", {
        headers: { "x-request-id": "req_happy_1" },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Request-Id")).toBe("req_happy_1");
    expect(okRes.headers.get("X-API-Version")).toBe("v1");
    expect(okRes.headers.get("X-RateLimit-Remaining")).toBe("0");

    const blockedRes = await handler(
      new NextRequest("http://localhost:3000/api/v1/zoom/status"),
    );
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers.get("Retry-After")).toBeTruthy();
  });

  it("masks unexpected errors as safe 500 Problem Details", async () => {
    mocks.resolveSession.mockResolvedValue({
      user: { id: "inst-1", role: "INSTRUCTOR" },
      session: {},
      authMethod: "api-key",
    });

    const handler = withV1Auth(async () => {
      throw new Error("DB secret crash");
    });
    const res = await handler(
      new NextRequest("http://localhost:3000/api/v1/zoom/status"),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("INTERNAL_SERVER_ERROR");
    expect(JSON.stringify(body)).not.toContain("DB secret crash");
  });
});
