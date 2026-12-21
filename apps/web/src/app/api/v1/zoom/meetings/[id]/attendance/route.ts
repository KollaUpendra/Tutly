import type { NextRequest } from "next/server";
import { z } from "zod";

import { getMeetingAttendanceReport } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  paginateArray,
  paginationQuerySchema,
  parsePathId,
  parseQueryParams,
  successResponse,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const attendanceQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["present", "partial", "absent"]).optional(),
  role: z.enum(["student", "mentor"]).optional(),
  search: z.string().trim().max(200).optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

export function GET(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(
    async (ctx) => {
      const { id } = await routeCtx.params;
      const meetingId = parsePathId(id, "id");
      const query = parseQueryParams(
        req.nextUrl.searchParams,
        attendanceQuerySchema,
      );

      const report = await getMeetingAttendanceReport(
        db,
        { id: ctx.user.id },
        meetingId,
      );

      let participants = report.participants;
      if (query.status) {
        participants = participants.filter((p) => p.status === query.status);
      }
      if (query.role) {
        participants = participants.filter(
          (p) => p.participantRole === query.role,
        );
      }
      if (query.search) {
        const q = query.search.toLowerCase();
        participants = participants.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.username.toLowerCase().includes(q) ||
            (p.email ?? "").toLowerCase().includes(q),
        );
      }

      const paginated = paginateArray(participants, query.page, query.limit);
      return successResponse(
        {
          meeting: report.meeting,
          participants: paginated.items,
          unmatchedGuests: report.unmatchedGuests,
        },
        ctx,
        { meta: paginated.meta },
      );
    },
    { requireStaff: true },
  )(req);
}
