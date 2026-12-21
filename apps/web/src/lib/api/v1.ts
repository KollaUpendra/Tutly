import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { NextResponse, type NextRequest } from "next/server";
import { z, type ZodError, type ZodType } from "zod";

import { resolveSession, type AuthMethod } from "@tutly/auth/api-key-session";
import type { SessionUser } from "@tutly/auth/session";
import { db } from "@tutly/db";
import { createLogger } from "@tutly/logger";
import { auth } from "@/server/auth";

const logger = createLogger("web:api:v1");

export const API_VERSION = "v1";
export const PROBLEM_JSON_CONTENT_TYPE = "application/problem+json";
export const ERROR_TYPE_BASE = "https://docs.tutly.in/errors";

export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNPROCESSABLE_ENTITY"
  | "RATE_LIMIT_EXCEEDED"
  | "INTERNAL_SERVER_ERROR";

export interface ProblemDetailErrorItem {
  field: string;
  message: string;
  code?: string;
}

/** RFC 7807 Problem Details envelope used across all `/api/v1/*` error responses. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: ApiErrorCode;
  requestId: string;
  errors?: ProblemDetailErrorItem[];
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface ApiSuccessEnvelope<T> {
  data: T;
  requestId: string;
  meta?: PaginationMeta;
}

export interface V1RequestContext {
  req: NextRequest;
  requestId: string;
  pathname: string;
  user: SessionUser;
  authMethod: AuthMethod;
  rateLimitHeaders: Record<string, string>;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function getOrCreateRequestId(req: Request): string {
  const incoming =
    req.headers.get("x-request-id") ?? req.headers.get("x-correlation-id");
  if (incoming && REQUEST_ID_PATTERN.test(incoming.trim())) {
    return incoming.trim();
  }
  return randomUUID();
}

const ERROR_TITLES: Record<ApiErrorCode, string> = {
  VALIDATION_ERROR: "Validation Error",
  BAD_REQUEST: "Bad Request",
  UNAUTHORIZED: "Unauthorized",
  FORBIDDEN: "Forbidden",
  NOT_FOUND: "Not Found",
  CONFLICT: "Conflict",
  UNPROCESSABLE_ENTITY: "Unprocessable Entity",
  RATE_LIMIT_EXCEEDED: "Too Many Requests",
  INTERNAL_SERVER_ERROR: "Internal Server Error",
};

const ERROR_SLUGS: Record<ApiErrorCode, string> = {
  VALIDATION_ERROR: "validation-error",
  BAD_REQUEST: "bad-request",
  UNAUTHORIZED: "unauthorized",
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not-found",
  CONFLICT: "conflict",
  UNPROCESSABLE_ENTITY: "unprocessable-entity",
  RATE_LIMIT_EXCEEDED: "rate-limit-exceeded",
  INTERNAL_SERVER_ERROR: "internal-server-error",
};

export function problemResponse(params: {
  status: number;
  code: ApiErrorCode;
  detail: string;
  instance: string;
  requestId: string;
  errors?: ProblemDetailErrorItem[];
  headers?: Record<string, string>;
}): NextResponse<ProblemDetails> {
  const body: ProblemDetails = {
    type: `${ERROR_TYPE_BASE}/${ERROR_SLUGS[params.code]}`,
    title: ERROR_TITLES[params.code],
    status: params.status,
    detail: params.detail,
    instance: params.instance,
    code: params.code,
    requestId: params.requestId,
    ...(params.errors && params.errors.length > 0
      ? { errors: params.errors }
      : {}),
  };

  return NextResponse.json(body, {
    status: params.status,
    headers: {
      "Content-Type": PROBLEM_JSON_CONTENT_TYPE,
      "X-Request-Id": params.requestId,
      "X-API-Version": API_VERSION,
      ...params.headers,
    },
  });
}

export function successResponse<T>(
  data: T,
  ctx: {
    requestId: string;
    rateLimitHeaders?: Record<string, string>;
  },
  opts?: {
    status?: number;
    meta?: PaginationMeta;
    headers?: Record<string, string>;
  },
): NextResponse<ApiSuccessEnvelope<T>> {
  const body: ApiSuccessEnvelope<T> = {
    data,
    requestId: ctx.requestId,
    ...(opts?.meta ? { meta: opts.meta } : {}),
  };

  return NextResponse.json(body, {
    status: opts?.status ?? 200,
    headers: {
      "X-Request-Id": ctx.requestId,
      "X-API-Version": API_VERSION,
      ...ctx.rateLimitHeaders,
      ...opts?.headers,
    },
  });
}

export function zodIssuesToProblemItems(
  error: ZodError,
): ProblemDetailErrorItem[] {
  return error.issues.map((issue) => ({
    field: issue.path.join(".") || "body",
    message: issue.message,
    code: issue.code,
  }));
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly errors?: ProblemDetailErrorItem[];

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    errors?: ProblemDetailErrorItem[],
  ) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

export function mapErrorToProblem(
  err: unknown,
  instance: string,
  requestId: string,
  extraHeaders?: Record<string, string>,
): NextResponse<ProblemDetails> {
  if (err instanceof ApiHttpError) {
    return problemResponse({
      status: err.status,
      code: err.code,
      detail: err.message,
      instance,
      requestId,
      errors: err.errors,
      headers: extraHeaders,
    });
  }

  if (err instanceof TRPCError) {
    switch (err.code) {
      case "BAD_REQUEST":
        return problemResponse({
          status: 400,
          code: "BAD_REQUEST",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "UNAUTHORIZED":
        return problemResponse({
          status: 401,
          code: "UNAUTHORIZED",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "FORBIDDEN":
        return problemResponse({
          status: 403,
          code: "FORBIDDEN",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "NOT_FOUND":
        return problemResponse({
          status: 404,
          code: "NOT_FOUND",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "CONFLICT":
        return problemResponse({
          status: 409,
          code: "CONFLICT",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "PRECONDITION_FAILED":
      case "UNPROCESSABLE_CONTENT":
        return problemResponse({
          status: 422,
          code: "UNPROCESSABLE_ENTITY",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      case "TOO_MANY_REQUESTS":
        return problemResponse({
          status: 429,
          code: "RATE_LIMIT_EXCEEDED",
          detail: err.message,
          instance,
          requestId,
          headers: extraHeaders,
        });
      default:
        break;
    }
  }

  // Never leak stack traces, SQL errors, or internal exception messages to clients.
  return problemResponse({
    status: 500,
    code: "INTERNAL_SERVER_ERROR",
    detail: "An unexpected internal error occurred.",
    instance,
    requestId,
    headers: extraHeaders,
  });
}

/* -------------------------------------------------------------------------- */
/* Request Parsing & Strict Validation                                        */
/* -------------------------------------------------------------------------- */

export async function parseJsonBody<T>(
  req: Request,
  schema: ZodType<T>,
): Promise<{ data: T; rawBody: string }> {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    throw new ApiHttpError(400, "BAD_REQUEST", "Unable to read request body");
  }

  if (!rawBody.trim()) {
    throw new ApiHttpError(400, "VALIDATION_ERROR", "Request body is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new ApiHttpError(400, "BAD_REQUEST", "Malformed JSON request body");
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new ApiHttpError(
      400,
      "VALIDATION_ERROR",
      "Request body validation failed",
      zodIssuesToProblemItems(result.error),
    );
  }

  return { data: result.data, rawBody };
}

export function parseQueryParams<T>(
  searchParams: URLSearchParams,
  schema: ZodType<T>,
): T {
  const obj: Record<string, string> = {};
  for (const [k, v] of searchParams.entries()) {
    obj[k] = v;
  }
  const result = schema.safeParse(obj);
  if (!result.success) {
    throw new ApiHttpError(
      400,
      "VALIDATION_ERROR",
      "Query parameter validation failed",
      zodIssuesToProblemItems(result.error),
    );
  }
  return result.data;
}

export const pathIdSchema = z
  .string()
  .trim()
  .min(1, "ID parameter is required")
  .max(128, "ID parameter is too long")
  .regex(/^[A-Za-z0-9_-]+$/, "ID contains invalid characters");

export function parsePathId(raw: string, label = "id"): string {
  const result = pathIdSchema.safeParse(raw);
  if (!result.success) {
    throw new ApiHttpError(
      400,
      "VALIDATION_ERROR",
      `Invalid path parameter: ${label}`,
      zodIssuesToProblemItems(result.error),
    );
  }
  return result.data;
}

/* -------------------------------------------------------------------------- */
/* Pagination                                                                 */
/* -------------------------------------------------------------------------- */

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function paginateArray<T>(
  items: T[],
  page: number,
  limit: number,
): { items: T[]; meta: PaginationMeta } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * limit;
  const slice = items.slice(offset, offset + limit);

  return {
    items: slice,
    meta: {
      page: safePage,
      limit,
      total,
      totalPages,
      hasNext: safePage < totalPages,
      hasPrev: safePage > 1 && total > 0,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Rate Limiting Hook (in-memory sliding window; Redis-swappable)             */
/* -------------------------------------------------------------------------- */

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetUnixSec: number;
  retryAfterSec: number;
  headers: Record<string, string>;
}

const DEFAULT_RATE_LIMIT: RateLimitConfig = {
  limit: 100,
  windowMs: 60_000,
};

const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(
  key: string,
  config: RateLimitConfig = DEFAULT_RATE_LIMIT,
  nowMs = Date.now(),
): RateLimitResult {
  const windowStart = nowMs - config.windowMs;
  const existing = (rateBuckets.get(key) ?? []).filter((ts) => ts > windowStart);
  const resetUnixSec = Math.ceil((nowMs + config.windowMs) / 1000);

  if (existing.length >= config.limit) {
    const oldest = existing[0] ?? nowMs;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + config.windowMs - nowMs) / 1000),
    );
    rateBuckets.set(key, existing);
    return {
      allowed: false,
      limit: config.limit,
      remaining: 0,
      resetUnixSec,
      retryAfterSec,
      headers: {
        "X-RateLimit-Limit": String(config.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(resetUnixSec),
        "Retry-After": String(retryAfterSec),
      },
    };
  }

  existing.push(nowMs);
  rateBuckets.set(key, existing);

  const remaining = Math.max(0, config.limit - existing.length);
  return {
    allowed: true,
    limit: config.limit,
    remaining,
    resetUnixSec,
    retryAfterSec: 0,
    headers: {
      "X-RateLimit-Limit": String(config.limit),
      "X-RateLimit-Remaining": String(remaining),
      "X-RateLimit-Reset": String(resetUnixSec),
    },
  };
}

export function _resetRateLimitBucketsForTest(): void {
  rateBuckets.clear();
}

/* -------------------------------------------------------------------------- */
/* Idempotency-Key Hook (24h TTL per user+method+path+key)                    */
/* -------------------------------------------------------------------------- */

interface IdempotencyEntry {
  requestHash: string;
  status: number;
  body: unknown;
  expiresAtMs: number;
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const idempotencyStore = new Map<string, IdempotencyEntry>();

function hashPayload(rawBody: string): string {
  return createHash("sha256").update(rawBody, "utf8").digest("hex");
}

export function validateIdempotencyKey(
  rawKey: string | null,
): string | null {
  if (rawKey === null || rawKey.trim() === "") return null;
  const trimmed = rawKey.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    throw new ApiHttpError(
      400,
      "VALIDATION_ERROR",
      "Idempotency-Key must be 8-128 characters matching [A-Za-z0-9._:-]",
      [{ field: "Idempotency-Key", message: "Invalid header format" }],
    );
  }
  return trimmed;
}

export async function executeWithIdempotency<T>(params: {
  userId: string;
  method: string;
  pathname: string;
  idempotencyKey: string | null;
  rawPayload: string;
  nowMs?: number;
  execute: () => Promise<{ status: number; data: T }>;
}): Promise<{
  status: number;
  data: T;
  replayed: boolean;
}> {
  if (!params.idempotencyKey) {
    const result = await params.execute();
    return { ...result, replayed: false };
  }

  const nowMs = params.nowMs ?? Date.now();
  const cacheKey = `${params.userId}:${params.method}:${params.pathname}:${params.idempotencyKey}`;
  const requestHash = hashPayload(params.rawPayload);

  const existing = idempotencyStore.get(cacheKey);
  if (existing && existing.expiresAtMs > nowMs) {
    if (existing.requestHash !== requestHash) {
      throw new ApiHttpError(
        409,
        "CONFLICT",
        "Idempotency-Key has already been used with a different request payload.",
      );
    }
    return {
      status: existing.status,
      data: existing.body as T,
      replayed: true,
    };
  }

  const result = await params.execute();
  idempotencyStore.set(cacheKey, {
    requestHash,
    status: result.status,
    body: result.data,
    expiresAtMs: nowMs + IDEMPOTENCY_TTL_MS,
  });

  return { ...result, replayed: false };
}

export function _resetIdempotencyStoreForTest(): void {
  idempotencyStore.clear();
}

/* -------------------------------------------------------------------------- */
/* Auth + Observability Route Wrapper                                         */
/* -------------------------------------------------------------------------- */

const STAFF_ROLES = new Set(["INSTRUCTOR", "ADMIN", "SUPER_ADMIN"]);

export function isStaffRole(role: string): boolean {
  return STAFF_ROLES.has(role);
}

export interface V1RouteOptions {
  requireStaff?: boolean;
  rateLimit?: RateLimitConfig;
}

/**
 * Wraps a `/api/v1/*` Next.js App Router handler with:
 * - Request/correlation ID propagation (`X-Request-Id`)
 * - Session / Bearer / API-key authentication (`resolveSession`)
 * - Optional staff RBAC gate (`INSTRUCTOR`, `ADMIN`, `SUPER_ADMIN`)
 * - Rate limiting with standard `X-RateLimit-*` headers and `429` Problem Details
 * - RFC 7807 error mapping with zero leaked internals
 * - Structured request logging (latency + outcome)
 */
export function withV1Auth(
  handler: (ctx: V1RequestContext) => Promise<Response>,
  opts: V1RouteOptions = {},
) {
  return async (req: NextRequest): Promise<Response> => {
    const startMs = Date.now();
    const requestId = getOrCreateRequestId(req);
    const pathname = req.nextUrl.pathname;

    let userId: string | null = null;
    let authMethod: AuthMethod | null = null;
    let status = 500;
    let rateLimitHeaders: Record<string, string> = {};

    try {
      const resolved = await resolveSession({
        auth,
        db,
        headers: req.headers,
        onError: (err) =>
          logger.error(
            { requestId, err: err instanceof Error ? err.message : String(err) },
            "v1 session resolution failed",
          ),
      });

      if (!resolved.user) {
        status = 401;
        return problemResponse({
          status: 401,
          code: "UNAUTHORIZED",
          detail:
            "Authentication required. Provide a valid session cookie, Bearer token, or Tutly API key (tutly_sk_...).",
          instance: pathname,
          requestId,
        });
      }

      userId = resolved.user.id;
      authMethod = resolved.authMethod;

      // Rate limit per authenticated user + route group
      const rl = checkRateLimit(
        `${resolved.user.id}:${pathname.split("/").slice(0, 5).join("/")}`,
        opts.rateLimit ?? DEFAULT_RATE_LIMIT,
      );
      rateLimitHeaders = rl.headers;

      if (!rl.allowed) {
        status = 429;
        return problemResponse({
          status: 429,
          code: "RATE_LIMIT_EXCEEDED",
          detail: `Rate limit exceeded. Retry after ${rl.retryAfterSec} second(s).`,
          instance: pathname,
          requestId,
          headers: rl.headers,
        });
      }

      if (opts.requireStaff && !isStaffRole(resolved.user.role)) {
        status = 403;
        return problemResponse({
          status: 403,
          code: "FORBIDDEN",
          detail:
            "Insufficient permissions. Instructor, Admin, or Super Admin role required.",
          instance: pathname,
          requestId,
          headers: rl.headers,
        });
      }

      const res = await handler({
        req,
        requestId,
        pathname,
        user: resolved.user,
        authMethod: resolved.authMethod,
        rateLimitHeaders: rl.headers,
      });

      status = res.status;
      return res;
    } catch (err) {
      const res = mapErrorToProblem(err, pathname, requestId, rateLimitHeaders);
      status = res.status;
      if (status >= 500) {
        logger.error(
          {
            requestId,
            method: req.method,
            pathname,
            userId,
            err: err instanceof Error ? err.message : String(err),
          },
          "v1 request failed with internal error",
        );
      }
      return res;
    } finally {
      logger.info(
        {
          requestId,
          method: req.method,
          pathname,
          status,
          durationMs: Date.now() - startMs,
          userId,
          authMethod,
        },
        "v1 request completed",
      );
    }
  };
}
