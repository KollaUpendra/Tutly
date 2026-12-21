import type { NextRequest } from "next/server";
import { z } from "zod";

import { getMeetingRecordingsList } from "@tutly/api/lib/zoom";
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

const recordingsQuerySchema = paginationQuerySchema.extend({
  fileType: z.string().trim().max(32).optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

export function GET(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(async (ctx) => {
    const { id } = await routeCtx.params;
    const meetingId = parsePathId(id, "id");
    const query = parseQueryParams(
      req.nextUrl.searchParams,
      recordingsQuerySchema,
    );

    let items = await getMeetingRecordingsList(
      db,
      { id: ctx.user.id },
      meetingId,
    );
    if (query.fileType) {
      const target = query.fileType.toUpperCase();
      items = items.filter((r) => r.fileType.toUpperCase() === target);
    }

    const paginated = paginateArray(items, query.page, query.limit);
    return successResponse(paginated.items, ctx, { meta: paginated.meta });
  })(req);
}
