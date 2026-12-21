import type { NextRequest } from "next/server";

import { joinZoomMeeting } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { parsePathId, successResponse, withV1Auth } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export function POST(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(async (ctx) => {
    const { id } = await routeCtx.params;
    const meetingId = parsePathId(id, "id");
    const result = await joinZoomMeeting(db, { id: ctx.user.id }, meetingId);
    return successResponse(result, ctx);
  })(req);
}
