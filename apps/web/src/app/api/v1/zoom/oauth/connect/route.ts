import { NextResponse } from "next/server";

import { createZoomOAuthConnectUrl } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { successResponse, withV1Auth } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

export const GET = withV1Auth(
  async (ctx) => {
    const { url } = await createZoomOAuthConnectUrl(db, {
      id: ctx.user.id,
      role: ctx.user.role,
    });

    const format = ctx.req.nextUrl.searchParams.get("format");
    const accept = ctx.req.headers.get("accept") ?? "";
    if (format === "json" || accept.includes("application/json")) {
      return successResponse({ authorizationUrl: url }, ctx);
    }

    return NextResponse.redirect(url, {
      status: 302,
      headers: {
        "X-Request-Id": ctx.requestId,
        "X-API-Version": "v1",
        ...ctx.rateLimitHeaders,
      },
    });
  },
  { requireStaff: true },
);
