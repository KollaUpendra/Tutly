import { NextResponse, type NextRequest } from "next/server";

import { createZoomOAuthConnectUrl } from "@tutly/api/lib/zoom";
import { resolveSession } from "@tutly/auth/api-key-session";
import { db } from "@tutly/db";
import { auth } from "@/server/auth";

export async function GET(req: NextRequest) {
  const { user } = await resolveSession({
    auth,
    db,
    headers: req.headers,
  });

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { url } = await createZoomOAuthConnectUrl(db, {
      id: user.id,
      role: user.role,
    });
    return NextResponse.redirect(url);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Zoom OAuth failed" },
      { status: 400 },
    );
  }
}
