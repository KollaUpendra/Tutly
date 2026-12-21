import { getZoomConnectionStatus } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { successResponse, withV1Auth } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

export const GET = withV1Auth(
  async (ctx) => {
    const status = await getZoomConnectionStatus(db, ctx.user.id);
    return successResponse(status, ctx);
  },
  { requireStaff: true },
);
