/**
 * Environment-backed configuration for the Zoom Meeting Integration.
 * Never hardcode credentials or secrets in source files.
 */

export const ZOOM_OAUTH_SCOPES = [
  "user:read:user",
  "user:read:email",
  "meeting:write:meeting",
  "meeting:read:meeting",
  "meeting:update:meeting",
  "meeting:delete:meeting",
  "meeting:read:list_meetings",
  "meeting:write:registrant",
  "meeting:read:list_registrants",
  "meeting:delete:registrant",
  "meeting:read:list_past_participants",
  "cloud_recording:read:list_user_recordings",
  "cloud_recording:read:recording",
] as const;

export type ZoomRecordingStorageEnvMode = "zoom_url" | "download_to_storage";

export interface ZoomConfig {
  frontendUrl: string;
  backendUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  webhookSecretToken: string;
  encryptionKeyHex: string;
  enableAltHostForMentors: boolean;
  singleWordLastNameFallback: string;
  minAttendancePercent: number;
  recordingStorageMode: ZoomRecordingStorageEnvMode;
}

export function getZoomConfig(): ZoomConfig {
  const frontendUrl = (
    process.env.FRONTEND_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.BETTER_AUTH_URL ??
    "http://localhost:3000"
  ).replace(/\/$/, "");

  const backendUrl = (
    process.env.BACKEND_URL ??
    process.env.BETTER_AUTH_URL ??
    frontendUrl
  ).replace(/\/$/, "");

  const redirectUri =
    process.env.ZOOM_REDIRECT_URI ?? `${backendUrl}/api/zoom/oauth/callback`;

  const parsedMinPercent = Number(process.env.ZOOM_MIN_ATTENDANCE_PERCENT ?? 75);
  const minAttendancePercent = Number.isFinite(parsedMinPercent)
    ? Math.max(0, Math.min(100, parsedMinPercent))
    : 75;

  const rawStorageMode = process.env.ZOOM_RECORDING_STORAGE_MODE ?? "zoom_url";
  const recordingStorageMode: ZoomRecordingStorageEnvMode =
    rawStorageMode === "download_to_storage"
      ? "download_to_storage"
      : "zoom_url";

  return {
    frontendUrl,
    backendUrl,
    clientId: process.env.ZOOM_CLIENT_ID ?? "",
    clientSecret: process.env.ZOOM_CLIENT_SECRET ?? "",
    redirectUri,
    webhookSecretToken: process.env.ZOOM_WEBHOOK_SECRET_TOKEN ?? "",
    encryptionKeyHex: process.env.ENCRYPTION_KEY ?? "",
    enableAltHostForMentors:
      process.env.ZOOM_ENABLE_ALT_HOST_FOR_MENTORS === "true",
    singleWordLastNameFallback:
      process.env.ZOOM_SINGLE_WORD_LAST_NAME_FALLBACK || "-",
    minAttendancePercent,
    recordingStorageMode,
  };
}

export function assertZoomOAuthConfigured(config = getZoomConfig()): void {
  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    throw new Error(
      "Zoom OAuth is not configured. Set ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, and ZOOM_REDIRECT_URI.",
    );
  }
}

export function assertZoomEncryptionKey(
  hexKey = getZoomConfig().encryptionKeyHex,
): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) {
    throw new Error(
      "ENCRYPTION_KEY must be a 64-character hex string (32 bytes for AES-256-GCM).",
    );
  }
  return Buffer.from(hexKey, "hex");
}
