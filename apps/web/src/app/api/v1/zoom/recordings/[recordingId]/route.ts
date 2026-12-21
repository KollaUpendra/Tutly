import type { NextRequest } from "next/server";

import { deleteZoomRecording } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { parsePathId, successResponse, withV1Auth } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ recordingId: string }> };

export function DELETE(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(
    async (ctx) => {
      const { recordingId } = await routeCtx.params;
      const validId = parsePathId(recordingId, "recordingId");
      const result = await deleteZoomRecording(
        db,
        { id: ctx.user.id },
        validId,
      );
      return successResponse(result, ctx);
    },
    { requireStaff: true },
  )(req);
}
