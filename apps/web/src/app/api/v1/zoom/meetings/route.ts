import { z } from "zod";

import {
  createZoomMeeting,
  listInstructorZoomMeetings,
  listMentorZoomMeetings,
  listStudentZoomMeetings,
} from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  ApiHttpError,
  executeWithIdempotency,
  isStaffRole,
  paginateArray,
  paginationQuerySchema,
  parseJsonBody,
  parseQueryParams,
  successResponse,
  validateIdempotencyKey,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const listMeetingsQuerySchema = paginationQuerySchema.extend({
  role: z.enum(["instructor", "mentor", "student"]).optional(),
  status: z.enum(["scheduled", "ended", "completed", "cancelled"]).optional(),
  search: z.string().trim().max(200).optional(),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const createMeetingBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  startTime: z.string().trim().min(1),
  duration: z.number().int().min(5).max(1440),
  timezone: z.string().trim().min(1).default("Asia/Kolkata"),
  autoRecording: z.enum(["cloud", "none"]).default("cloud"),
  studentIds: z.array(z.string().min(1)).max(500).default([]),
  mentorIds: z.array(z.string().min(1)).max(100).default([]),
  groupIds: z.array(z.string().min(1)).max(50).default([]),
  useAlternativeHostForMentors: z.boolean().default(false),
});

export const GET = withV1Auth(async (ctx) => {
  const query = parseQueryParams(
    ctx.req.nextUrl.searchParams,
    listMeetingsQuerySchema,
  );

  const effectiveRole =
    query.role ??
    (isStaffRole(ctx.user.role)
      ? "instructor"
      : ctx.user.role === "MENTOR"
        ? "mentor"
        : "student");

  if (effectiveRole === "instructor" && !isStaffRole(ctx.user.role)) {
    throw new ApiHttpError(
      403,
      "FORBIDDEN",
      "Only instructors, admins, or super admins can list hosted meetings.",
    );
  }

  let items: Array<{
    id: string;
    title: string;
    description: string | null;
    status: string;
    startTime: Date;
    [key: string]: unknown;
  }>;

  if (effectiveRole === "instructor") {
    items = (await listInstructorZoomMeetings(db, ctx.user.id)) as typeof items;
  } else if (effectiveRole === "mentor") {
    items = (await listMentorZoomMeetings(db, ctx.user.id)) as typeof items;
  } else {
    items = (await listStudentZoomMeetings(db, ctx.user.id)) as typeof items;
  }

  if (query.status) {
    items = items.filter((m) => m.status === query.status);
  }
  if (query.search) {
    const q = query.search.toLowerCase();
    items = items.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        (m.description ?? "").toLowerCase().includes(q),
    );
  }

  items.sort((a, b) => {
    const diff =
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
    return query.sortOrder === "asc" ? diff : -diff;
  });

  const paginated = paginateArray(items, query.page, query.limit);
  return successResponse(paginated.items, ctx, { meta: paginated.meta });
});

export const POST = withV1Auth(
  async (ctx) => {
    const idempotencyKey = validateIdempotencyKey(
      ctx.req.headers.get("idempotency-key"),
    );
    const { data, rawBody } = await parseJsonBody(
      ctx.req,
      createMeetingBodySchema,
    );

    const outcome = await executeWithIdempotency({
      userId: ctx.user.id,
      method: "POST",
      pathname: ctx.pathname,
      idempotencyKey,
      rawPayload: rawBody,
      execute: async () => {
        const created = await createZoomMeeting(
          db,
          { id: ctx.user.id, role: ctx.user.role },
          data,
        );
        return { status: 201, data: created };
      },
    });

    return successResponse(outcome.data, ctx, {
      status: outcome.status,
      headers: outcome.replayed
        ? { "X-Idempotent-Replay": "true" }
        : undefined,
    });
  },
  { requireStaff: true, rateLimit: { limit: 30, windowMs: 60_000 } },
);
