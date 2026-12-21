import {
  ZOOM_OAUTH_SCOPES,
  assertZoomOAuthConfigured,
  getZoomConfig,
} from "./config";
import type { RawZoomParticipant } from "./utils";
import { doubleEncodeZoomUuid } from "./utils";

const ZOOM_AUTH_BASE = "https://zoom.us";
const ZOOM_API_BASE = "https://api.zoom.us/v2";

export type FetchLike = typeof fetch;

export class ZoomApiError extends Error {
  readonly status: number;
  readonly zoomCode?: number;
  readonly rawBody?: unknown;

  constructor(
    message: string,
    opts: { status: number; zoomCode?: number; rawBody?: unknown },
  ) {
    super(message);
    this.name = "ZoomApiError";
    this.status = opts.status;
    this.zoomCode = opts.zoomCode;
    this.rawBody = opts.rawBody;
  }
}

export interface ZoomTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope?: string;
}

export interface ZoomUserProfile {
  id: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  type: number; // 1 = Basic, 2+ = Licensed
}

export interface ZoomMeetingResponse {
  id: number | string;
  uuid?: string;
  host_id?: string;
  topic: string;
  start_time?: string;
  duration?: number;
  timezone?: string;
  join_url?: string;
  start_url?: string;
  password?: string;
  status?: string;
  settings?: {
    auto_recording?: string;
    alternative_hosts?: string;
  };
}

export interface ZoomRegistrantInput {
  first_name: string;
  last_name: string;
  email: string;
}

export interface ZoomRegistrantResponse {
  id?: string;
  registrant_id?: string;
  join_url: string;
  topic?: string;
}

export interface ZoomPastMeetingDetails {
  uuid: string;
  id: number | string;
  topic?: string;
  start_time?: string;
  end_time?: string;
  duration?: number;
  participants_count?: number;
  user_email?: string;
  user_name?: string;
}

export interface ZoomRecordingFile {
  id: string;
  meeting_id?: string;
  recording_start?: string;
  recording_end?: string;
  file_type: string;
  file_extension?: string;
  file_size?: number;
  play_url?: string;
  download_url?: string;
  status?: string;
  recording_type?: string;
}

export interface ZoomRecordingsResponse {
  uuid?: string;
  id?: number | string;
  topic?: string;
  duration?: number;
  start_time?: string;
  recording_files?: ZoomRecordingFile[];
}

export interface CreateMeetingInput {
  topic: string;
  agenda?: string;
  startTimeIso: string;
  duration: number;
  timezone: string;
  autoRecording?: "cloud" | "none";
  alternativeHosts?: string[];
}

export interface CreateMeetingResult {
  meeting: ZoomMeetingResponse;
  autoRecordingApplied: "cloud" | "none";
  warnings: string[];
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

async function parseZoomJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (!res.ok) {
    const obj =
      parsed && typeof parsed === "object"
        ? (parsed as { code?: number; message?: string; error?: string; reason?: string })
        : {};
    const message =
      obj.message ?? obj.reason ?? obj.error ?? `Zoom API error (${res.status})`;
    throw new ZoomApiError(message, {
      status: res.status,
      zoomCode: typeof obj.code === "number" ? obj.code : undefined,
      rawBody: parsed,
    });
  }

  return parsed as T;
}

export function buildZoomAuthorizeUrl(
  state: string,
  config = getZoomConfig(),
): string {
  assertZoomOAuthConfigured(config);
  const url = new URL(`${ZOOM_AUTH_BASE}/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("scope", ZOOM_OAUTH_SCOPES.join(" "));
  return url.toString();
}

export async function exchangeZoomAuthCode(
  code: string,
  opts?: { config?: ReturnType<typeof getZoomConfig>; fetchFn?: FetchLike },
): Promise<ZoomTokenResponse> {
  const config = opts?.config ?? getZoomConfig();
  assertZoomOAuthConfigured(config);
  const fetchFn = opts?.fetchFn ?? fetch;

  const url = new URL(`${ZOOM_AUTH_BASE}/oauth/token`);
  url.searchParams.set("grant_type", "authorization_code");
  url.searchParams.set("code", code);
  url.searchParams.set("redirect_uri", config.redirectUri);

  const res = await fetchFn(url.toString(), {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(config.clientId, config.clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  return parseZoomJson<ZoomTokenResponse>(res);
}

export async function refreshZoomTokens(
  refreshToken: string,
  opts?: { config?: ReturnType<typeof getZoomConfig>; fetchFn?: FetchLike },
): Promise<ZoomTokenResponse> {
  const config = opts?.config ?? getZoomConfig();
  assertZoomOAuthConfigured(config);
  const fetchFn = opts?.fetchFn ?? fetch;

  const url = new URL(`${ZOOM_AUTH_BASE}/oauth/token`);
  url.searchParams.set("grant_type", "refresh_token");
  url.searchParams.set("refresh_token", refreshToken);

  const res = await fetchFn(url.toString(), {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(config.clientId, config.clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  return parseZoomJson<ZoomTokenResponse>(res);
}

export async function getZoomCurrentUser(
  accessToken: string,
  fetchFn: FetchLike = fetch,
): Promise<ZoomUserProfile> {
  const res = await fetchFn(`${ZOOM_API_BASE}/users/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return parseZoomJson<ZoomUserProfile>(res);
}

function buildMeetingPayload(
  input: CreateMeetingInput,
  opts: { includeAltHosts: boolean; autoRecording: "cloud" | "none" },
) {
  const settings: Record<string, unknown> = {
    host_video: true,
    participant_video: true,
    join_before_host: false,
    mute_upon_entry: true,
    approval_type: 0, // Automatically approve registrants
    registration_type: 1, // Attendees register once and can attend any occurrence
    registrants_email_notification: false,
    auto_recording: opts.autoRecording,
    allow_multiple_devices: true,
    meeting_authentication: false,
  };

  if (
    opts.includeAltHosts &&
    input.alternativeHosts &&
    input.alternativeHosts.length > 0
  ) {
    settings.alternative_hosts = input.alternativeHosts.join(",");
    settings.alternative_hosts_email_notification = false;
  }

  return {
    topic: input.topic,
    type: 2, // Scheduled meeting
    start_time: input.startTimeIso,
    duration: input.duration,
    timezone: input.timezone,
    agenda: input.agenda ?? "",
    settings,
  };
}

/**
 * Creates a Zoom scheduled meeting with registration enabled.
 * Gracefully retries if:
 * - Zoom rejects `alternative_hosts` with error code `1114` or `1115`
 * - Instructor's Zoom plan does not permit cloud recording
 */
export async function createZoomMeetingApi(
  accessToken: string,
  input: CreateMeetingInput,
  fetchFn: FetchLike = fetch,
): Promise<CreateMeetingResult> {
  const warnings: string[] = [];
  let includeAltHosts = Boolean(
    input.alternativeHosts && input.alternativeHosts.length > 0,
  );
  let autoRecording: "cloud" | "none" = input.autoRecording ?? "cloud";

  for (let attempt = 0; attempt < 3; attempt++) {
    const payload = buildMeetingPayload(input, {
      includeAltHosts,
      autoRecording,
    });
    const res = await fetchFn(`${ZOOM_API_BASE}/users/me/meetings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    try {
      const meeting = await parseZoomJson<ZoomMeetingResponse>(res);
      return { meeting, autoRecordingApplied: autoRecording, warnings };
    } catch (err) {
      if (!(err instanceof ZoomApiError)) throw err;

      // Error 1114 / 1115: invalid/ineligible alternative host
      if (
        includeAltHosts &&
        (err.zoomCode === 1114 || err.zoomCode === 1115)
      ) {
        includeAltHosts = false;
        warnings.push(
          `Zoom rejected alternative_hosts (code ${err.zoomCode}); meeting was created without alternative hosts. Mentors remain registered with the (Mentor) tag.`,
        );
        continue;
      }

      // Plan does not support cloud recording
      const msgLower = err.message.toLowerCase();
      if (
        autoRecording === "cloud" &&
        err.status === 400 &&
        (msgLower.includes("cloud recording") ||
          msgLower.includes("auto_recording") ||
          msgLower.includes("recording"))
      ) {
        autoRecording = "none";
        warnings.push(
          "Cloud recording is not supported on this Zoom plan; meeting was created with auto-recording disabled.",
        );
        continue;
      }

      throw err;
    }
  }

  throw new Error("Failed to create Zoom meeting after fallback retries");
}

export async function getZoomMeetingApi(
  accessToken: string,
  zoomMeetingId: string,
  fetchFn: FetchLike = fetch,
): Promise<ZoomMeetingResponse> {
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(zoomMeetingId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  return parseZoomJson<ZoomMeetingResponse>(res);
}

export async function updateZoomMeetingApi(
  accessToken: string,
  zoomMeetingId: string,
  patch: Partial<{
    topic: string;
    agenda: string;
    start_time: string;
    duration: number;
    timezone: string;
    settings: Record<string, unknown>;
  }>,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(zoomMeetingId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(patch),
    },
  );
  if (res.status === 204) return;
  await parseZoomJson(res);
}

export async function deleteZoomMeetingApi(
  accessToken: string,
  zoomMeetingId: string,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(zoomMeetingId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (res.status === 204 || res.status === 404) return;
  await parseZoomJson(res);
}

export async function addZoomRegistrantApi(
  accessToken: string,
  zoomMeetingId: string,
  registrant: ZoomRegistrantInput,
  fetchFn: FetchLike = fetch,
): Promise<ZoomRegistrantResponse> {
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(zoomMeetingId)}/registrants`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        first_name: registrant.first_name,
        last_name: registrant.last_name,
        email: registrant.email,
      }),
    },
  );
  return parseZoomJson<ZoomRegistrantResponse>(res);
}

export async function deleteZoomRegistrantApi(
  accessToken: string,
  zoomMeetingId: string,
  registrantId: string,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(zoomMeetingId)}/registrants/${encodeURIComponent(registrantId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (res.status === 204 || res.status === 404) return;
  await parseZoomJson(res);
}

export async function getPastMeetingDetailsApi(
  accessToken: string,
  meetingIdOrUuid: string,
  fetchFn: FetchLike = fetch,
): Promise<ZoomPastMeetingDetails> {
  const encoded = doubleEncodeZoomUuid(meetingIdOrUuid);
  const res = await fetchFn(`${ZOOM_API_BASE}/past_meetings/${encoded}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return parseZoomJson<ZoomPastMeetingDetails>(res);
}

/**
 * Fetches ALL pages of past meeting participants following `next_page_token`.
 */
export async function listPastMeetingParticipantsApi(
  accessToken: string,
  meetingIdOrUuid: string,
  fetchFn: FetchLike = fetch,
): Promise<RawZoomParticipant[]> {
  const encoded = doubleEncodeZoomUuid(meetingIdOrUuid);
  const all: RawZoomParticipant[] = [];
  let nextPageToken: string | undefined;

  do {
    const url = new URL(`${ZOOM_API_BASE}/past_meetings/${encoded}/participants`);
    url.searchParams.set("page_size", "300");
    if (nextPageToken) {
      url.searchParams.set("next_page_token", nextPageToken);
    }

    const res = await fetchFn(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = await parseZoomJson<{
      participants?: RawZoomParticipant[];
      next_page_token?: string;
    }>(res);

    if (Array.isArray(data.participants)) {
      all.push(...data.participants);
    }
    nextPageToken = data.next_page_token?.trim() || undefined;
  } while (nextPageToken);

  return all;
}

export async function listMeetingRecordingsApi(
  accessToken: string,
  meetingIdOrUuid: string,
  fetchFn: FetchLike = fetch,
): Promise<ZoomRecordingsResponse> {
  const encoded = doubleEncodeZoomUuid(meetingIdOrUuid);
  const res = await fetchFn(
    `${ZOOM_API_BASE}/meetings/${encoded}/recordings`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  return parseZoomJson<ZoomRecordingsResponse>(res);
}
