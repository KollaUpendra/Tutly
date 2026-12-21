import { z } from "zod";

import { getMyZoomAttendance } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  paginateArray,
  paginationQuerySchema,
  parseQueryParams,
  successResponse,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const myAttendanceQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["present", "partial", "absent"]).optional(),
});

export const GET = withV1Auth(async (ctx) => {
  const query = parseQueryParams(
    ctx.req.nextUrl.searchParams,
    myAttendanceQuerySchema,
  );
  let rows = await getMyZoomAttendance(db, ctx.user.id);
  if (query.status) {
    rows = rows.filter((r) => r.status === query.status);
  }
  const paginated = paginateArray(rows, query.page, query.limit);
  return successResponse(paginated.items, ctx, { meta: paginated.meta });
});
