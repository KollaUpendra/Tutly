import { disconnectZoomConnection } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { successResponse, withV1Auth } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

export const DELETE = withV1Auth(
  async (ctx) => {
    const result = await disconnectZoomConnection(db, ctx.user.id);
    return successResponse(result, ctx);
  },
  { requireStaff: true },
);
