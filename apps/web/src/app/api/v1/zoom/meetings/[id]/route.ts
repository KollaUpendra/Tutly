import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  cancelZoomMeeting,
  getZoomMeetingDetail,
  updateZoomMeeting,
} from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  parseJsonBody,
  parsePathId,
  successResponse,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const updateMeetingBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    startTime: z.string().trim().min(1).optional(),
    duration: z.number().int().min(5).max(1440).optional(),
    timezone: z.string().trim().min(1).optional(),
    autoRecording: z.enum(["cloud", "none"]).optional(),
    studentIds: z.array(z.string().min(1)).max(500).optional(),
    mentorIds: z.array(z.string().min(1)).max(100).optional(),
    groupIds: z.array(z.string().min(1)).max(50).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "At least one field must be provided to update the meeting",
  });

type RouteContext = { params: Promise<{ id: string }> };

export function GET(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(async (ctx) => {
    const { id } = await routeCtx.params;
    const meetingId = parsePathId(id, "id");
    const detail = await getZoomMeetingDetail(db, meetingId, {
      id: ctx.user.id,
      role: ctx.user.role,
    });
    return successResponse(detail, ctx);
  })(req);
}

export function PATCH(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(
    async (ctx) => {
      const { id } = await routeCtx.params;
      const meetingId = parsePathId(id, "id");
      const { data } = await parseJsonBody(req, updateMeetingBodySchema);
      const updated = await updateZoomMeeting(
        db,
        { id: ctx.user.id },
        { id: meetingId, ...data },
      );
      return successResponse(updated, ctx);
    },
    { requireStaff: true },
  )(req);
}

export function DELETE(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(
    async (ctx) => {
      const { id } = await routeCtx.params;
      const meetingId = parsePathId(id, "id");
      const cancelled = await cancelZoomMeeting(
        db,
        { id: ctx.user.id },
        meetingId,
      );
      return successResponse(cancelled, ctx);
    },
    { requireStaff: true },
  )(req);
}
