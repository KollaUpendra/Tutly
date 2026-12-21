import { NextResponse, type NextRequest } from "next/server";

import { handleZoomWebhook } from "@tutly/api/lib/zoom";
import { db } from "@tutly/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // Read RAW request body BEFORE any JSON parsing so HMAC verification matches exactly
  const rawBody = await req.text();
  const timestampHeader = req.headers.get("x-zm-request-timestamp");
  const signatureHeader = req.headers.get("x-zm-signature");

  const result = await handleZoomWebhook(db, {
    rawBody,
    timestampHeader,
    signatureHeader,
  });

  return NextResponse.json(result.body, { status: result.status });
}
