import { NextResponse, type NextRequest } from "next/server";

import { getZoomConfig, handleZoomOAuthCallback } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";
import { createLogger } from "@tutly/logger";

const logger = createLogger("web:api:zoom:oauth-callback");

export async function GET(req: NextRequest) {
  const { frontendUrl } = getZoomConfig();
  const returnPath = "/tutor/meetings";
  const searchParams = req.nextUrl.searchParams;
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const error = searchParams.get("error");

  try {
    await handleZoomOAuthCallback(db, { code, state, error });
    return NextResponse.redirect(`${frontendUrl}${returnPath}?zoom=connected`);
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Zoom OAuth callback failed",
    );
    return NextResponse.redirect(`${frontendUrl}${returnPath}?zoom=failed`);
  }
}
