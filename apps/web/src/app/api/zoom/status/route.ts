import { NextResponse, type NextRequest } from "next/server";

import { getZoomConnectionStatus } from "@tutly/api/lib/zoom";
import { resolveSession } from "@tutly/auth/api-key-session";
import { db } from "@tutly/db";
import { auth } from "@/server/auth";

export async function GET(req: NextRequest) {
  const { user } = await resolveSession({ auth, db, headers: req.headers });
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const status = await getZoomConnectionStatus(db, user.id);
  return NextResponse.json(status);
}
