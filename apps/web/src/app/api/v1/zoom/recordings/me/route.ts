import { z } from "zod";

import { getMyZoomRecordings } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  paginateArray,
  paginationQuerySchema,
  parseQueryParams,
  successResponse,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const myRecordingsQuerySchema = paginationQuerySchema.extend({
  fileType: z.string().trim().max(32).optional(),
  search: z.string().trim().max(200).optional(),
});

export const GET = withV1Auth(async (ctx) => {
  const query = parseQueryParams(
    ctx.req.nextUrl.searchParams,
    myRecordingsQuerySchema,
  );
  let items = await getMyZoomRecordings(db, ctx.user.id);
  if (query.fileType) {
    const target = query.fileType.toUpperCase();
    items = items.filter((r) => r.fileType.toUpperCase() === target);
  }
  if (query.search) {
    const q = query.search.toLowerCase();
    items = items.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.meetingTitle.toLowerCase().includes(q),
    );
  }
  const paginated = paginateArray(items, query.page, query.limit);
  return successResponse(paginated.items, ctx, { meta: paginated.meta });
});
