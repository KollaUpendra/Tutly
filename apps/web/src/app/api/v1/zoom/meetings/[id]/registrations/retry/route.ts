import type { NextRequest } from "next/server";

import { retryFailedZoomRegistrations } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import {
  executeWithIdempotency,
  parsePathId,
  successResponse,
  validateIdempotencyKey,
  withV1Auth,
} from "@/lib/api/v1";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export function POST(req: NextRequest, routeCtx: RouteContext) {
  return withV1Auth(
    async (ctx) => {
      const { id } = await routeCtx.params;
      const meetingId = parsePathId(id, "id");
      const idempotencyKey = validateIdempotencyKey(
        req.headers.get("idempotency-key"),
      );

      const outcome = await executeWithIdempotency({
        userId: ctx.user.id,
        method: "POST",
        pathname: ctx.pathname,
        idempotencyKey,
        rawPayload: meetingId,
        execute: async () => {
          const result = await retryFailedZoomRegistrations(
            db,
            { id: ctx.user.id },
            meetingId,
          );
          return { status: 200, data: result };
        },
      });

      return successResponse(outcome.data, ctx, {
        status: outcome.status,
        headers: outcome.replayed
          ? { "X-Idempotent-Replay": "true" }
          : undefined,
      });
    },
    { requireStaff: true, rateLimit: { limit: 20, windowMs: 60_000 } },
  )(req);
}
