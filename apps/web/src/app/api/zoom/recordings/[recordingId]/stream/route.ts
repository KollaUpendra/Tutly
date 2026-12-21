import { TRPCError } from "@trpc/server";
import { NextResponse, type NextRequest } from "next/server";

import { resolveRecordingStreamTarget } from "@tutly/api/lib/zoom";
import { resolveSession } from "@tutly/auth/api-key-session";
import { db } from "@tutly/db";
import { auth } from "@/server/auth";

export const dynamic = "force-dynamic";

function trpcCodeToStatus(code: TRPCError["code"]): number {
  switch (code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "BAD_REQUEST":
      return 400;
    default:
      return 500;
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ recordingId: string }> },
) {
  const { user } = await resolveSession({ auth, db, headers: req.headers });
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { recordingId } = await context.params;

  try {
    const target = await resolveRecordingStreamTarget(
      db,
      { id: user.id },
      recordingId,
    );

    if (target.mode === "redirect") {
      return NextResponse.redirect(target.url, { status: 302 });
    }

    // Forward Range header so HTML5 video scrubbing works cleanly without exposing tokens
    const forwardHeaders: Record<string, string> = { ...target.headers };
    const range = req.headers.get("range");
    if (range) {
      forwardHeaders.Range = range;
    }

    const upstream = await fetch(target.url, { headers: forwardHeaders });
    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { error: "Unable to stream recording from Zoom" },
        { status: upstream.status },
      );
    }

    const responseHeaders = new Headers();
    responseHeaders.set(
      "Content-Type",
      upstream.headers.get("content-type") ?? target.contentType,
    );
    responseHeaders.set("Accept-Ranges", "bytes");
    responseHeaders.set("Cache-Control", "private, max-age=300");

    for (const h of ["content-length", "content-range"]) {
      const value = upstream.headers.get(h);
      if (value) responseHeaders.set(h, value);
    }

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (err) {
    if (err instanceof TRPCError) {
      return NextResponse.json(
        { error: err.message },
        { status: trpcCodeToStatus(err.code) },
      );
    }
    return NextResponse.json(
      { error: "Failed to stream recording" },
      { status: 500 },
    );
  }
}
