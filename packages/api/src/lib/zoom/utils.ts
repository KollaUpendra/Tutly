export type ZoomParticipantRoleValue = "student" | "mentor";

export interface ZoomRegistrantName {
  first_name: string;
  last_name: string;
  full_name: string;
}

const ZOOM_NAME_FIELD_MAX = 64;
const MENTOR_TAG = "(Mentor)";

export function normalizeDisplayName(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/**
 * Builds Zoom registrant `{ first_name, last_name }` fields from a website
 * display name/username. Never allows empty names or empty `last_name`
 * (Zoom rejects empty `last_name` with HTTP 400 code 300).
 */
export function buildZoomRegistrantName(
  displayName: string,
  role: ZoomParticipantRoleValue,
  fallback?: string,
): ZoomRegistrantName {
  const cleanName = normalizeDisplayName(displayName);
  if (!cleanName) {
    throw new Error("Participant display name cannot be empty");
  }

  if (role === "mentor") {
    const first_name =
      cleanName.length > ZOOM_NAME_FIELD_MAX
        ? cleanName.slice(0, ZOOM_NAME_FIELD_MAX).trim()
        : cleanName;
    const last_name = MENTOR_TAG;
    return {
      first_name,
      last_name,
      full_name: `${first_name} ${last_name}`,
    };
  }

  const parts = cleanName.split(" ");
  if (parts.length === 1) {
    const safeFallback =
      normalizeDisplayName(
        fallback ?? process.env.ZOOM_SINGLE_WORD_LAST_NAME_FALLBACK ?? "-",
      ) || "-";
    const first_name = parts[0]!.slice(0, ZOOM_NAME_FIELD_MAX);
    const last_name = safeFallback.slice(0, ZOOM_NAME_FIELD_MAX);
    return {
      first_name,
      last_name,
      full_name: `${first_name} ${last_name}`,
    };
  }

  const first_name = parts[0]!.slice(0, ZOOM_NAME_FIELD_MAX);
  const last_name = parts.slice(1).join(" ").slice(0, ZOOM_NAME_FIELD_MAX);
  return {
    first_name,
    last_name,
    full_name: `${first_name} ${last_name}`,
  };
}

/**
 * Double-encodes Zoom meeting UUIDs that begin with `/` or contain `//`.
 * Zoom's REST API requires this or returns 404 for those past meetings.
 */
export function doubleEncodeZoomUuid(uuidOrId: string): string {
  if (uuidOrId.startsWith("/") || uuidOrId.includes("//")) {
    return encodeURIComponent(encodeURIComponent(uuidOrId));
  }
  return encodeURIComponent(uuidOrId);
}

/**
 * Formats a UTC Date into Zoom's `yyyy-MM-ddTHH:mm:ssZ` ISO string.
 */
export function toZoomStartTimeIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Converts a local date-time string (e.g. "2026-06-15T18:30" or
 * "2026-06-15T18:30:00") in the given IANA timezone (default "Asia/Kolkata")
 * to a UTC `Date`. If the input already includes an explicit offset or `Z`,
 * it is parsed directly as an absolute instant.
 */
export function toUtcFromTimezone(
  dateTimeInput: string | Date,
  timezone = "Asia/Kolkata",
): Date {
  if (dateTimeInput instanceof Date) {
    if (Number.isNaN(dateTimeInput.getTime())) {
      throw new Error("Invalid start time date");
    }
    return dateTimeInput;
  }

  const trimmed = dateTimeInput.trim();
  if (!trimmed) {
    throw new Error("Start time is required");
  }

  // Already has explicit timezone offset (Z or ±HH:MM)
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid ISO datetime: ${trimmed}`);
    }
    return parsed;
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid local datetime format: ${trimmed}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? "0");

  // Validate timezone by constructing formatter
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  // Initial guess treating the components as UTC
  const utcGuessMs = Date.UTC(year, month - 1, day, hour, minute, second);

  const getOffsetMs = (ms: number): number => {
    const parts = formatter.formatToParts(new Date(ms));
    const map: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== "literal") {
        map[part.type] = Number(part.value);
      }
    }
    const h = map.hour === 24 ? 0 : (map.hour ?? 0);
    const asUtc = Date.UTC(
      map.year ?? 0,
      (map.month ?? 1) - 1,
      map.day ?? 1,
      h,
      map.minute ?? 0,
      map.second ?? 0,
    );
    return asUtc - ms;
  };

  // Refine offset once for DST boundaries
  const offset1 = getOffsetMs(utcGuessMs);
  const candidate = utcGuessMs - offset1;
  const offset2 = getOffsetMs(candidate);
  return new Date(utcGuessMs - offset2);
}

export interface RawZoomParticipant {
  id?: string;
  user_id?: string;
  registrant_id?: string;
  name?: string;
  user_email?: string;
  join_time?: string;
  leave_time?: string;
  duration?: number;
  failover?: boolean;
}

export interface AttendanceSessionEntry {
  joinTime: string;
  leaveTime: string;
  durationSeconds: number;
  durationMinutes: number;
}

export interface AggregatedParticipant {
  key: string;
  registrantId: string | null;
  name: string;
  normalizedName: string;
  email: string | null;
  totalDurationSeconds: number;
  totalDurationMinutes: number;
  firstJoinedAt: Date | null;
  lastLeftAt: Date | null;
  sessionCount: number;
  sessions: AttendanceSessionEntry[];
}

export interface MatchableRegistration {
  userId: string;
  participantRole: ZoomParticipantRoleValue;
  zoomRegistrantId: string | null;
  zoomRegisteredName: string;
  email: string | null;
}

export type MatchedByValue =
  | "registrant_id"
  | "registered_name"
  | "email"
  | "unmatched";

/**
 * Matches a single Zoom participant entry back to a website registration in
 * strict priority order:
 * 1. `registrant_id` === `zoomRegistrantId`
 * 2. normalized `name` === normalized `zoomRegisteredName`
 * 3. lowercased `user_email` === lowercased user `email`
 */
export function matchParticipantToRegistration(
  participant: {
    registrantId?: string | null;
    name?: string | null;
    email?: string | null;
  },
  registrations: MatchableRegistration[],
): { registration: MatchableRegistration | null; matchedBy: MatchedByValue } {
  const regId = participant.registrantId?.trim() || "";
  if (regId) {
    const byRegId = registrations.find(
      (r) => r.zoomRegistrantId && r.zoomRegistrantId.trim() === regId,
    );
    if (byRegId) return { registration: byRegId, matchedBy: "registrant_id" };
  }

  const normalizedName = normalizeDisplayName(
    participant.name ?? "",
  ).toLowerCase();
  if (normalizedName) {
    const byName = registrations.find(
      (r) =>
        normalizeDisplayName(r.zoomRegisteredName).toLowerCase() ===
        normalizedName,
    );
    if (byName) return { registration: byName, matchedBy: "registered_name" };
  }

  const email = participant.email?.trim().toLowerCase() || "";
  if (email) {
    const byEmail = registrations.find(
      (r) => r.email && r.email.trim().toLowerCase() === email,
    );
    if (byEmail) return { registration: byEmail, matchedBy: "email" };
  }

  return { registration: null, matchedBy: "unmatched" };
}

/**
 * Groups multiple join/leave sessions per participant (handling disconnects and
 * rejoins cleanly) and sums total duration across all sessions.
 */
export function aggregateParticipantSessions(
  rawParticipants: RawZoomParticipant[],
  options?: {
    hostEmail?: string | null;
    hostName?: string | null;
    registrations?: MatchableRegistration[];
  },
): {
  matched: Array<{
    userId: string;
    participantRole: ZoomParticipantRoleValue;
    matchedBy: MatchedByValue;
    aggregate: AggregatedParticipant;
  }>;
  unmatched: AggregatedParticipant[];
} {
  const hostEmail = options?.hostEmail?.trim().toLowerCase() || null;
  const hostName = options?.hostName
    ? normalizeDisplayName(options.hostName).toLowerCase()
    : null;
  const registrations = options?.registrations ?? [];

  const matchedMap = new Map<
    string,
    {
      userId: string;
      participantRole: ZoomParticipantRoleValue;
      matchedBy: MatchedByValue;
      aggregate: AggregatedParticipant;
    }
  >();
  const unmatchedMap = new Map<string, AggregatedParticipant>();

  const matchedPriority: Record<MatchedByValue, number> = {
    registrant_id: 3,
    registered_name: 2,
    email: 1,
    unmatched: 0,
  };

  for (const raw of rawParticipants) {
    const rawEmail = raw.user_email?.trim().toLowerCase() || null;
    const rawName = normalizeDisplayName(raw.name ?? "");
    const normalizedName = rawName.toLowerCase();
    const registrantId = raw.registrant_id?.trim() || null;

    // Ignore host/instructor's own entry when computing participant counts
    if (hostEmail && rawEmail && rawEmail === hostEmail) continue;
    if (hostName && !registrantId && normalizedName === hostName && !rawEmail) {
      continue;
    }

    const joinDate = raw.join_time ? new Date(raw.join_time) : null;
    const leaveDate = raw.leave_time ? new Date(raw.leave_time) : null;

    let durationSeconds = 0;
    if (typeof raw.duration === "number" && Number.isFinite(raw.duration)) {
      durationSeconds = Math.max(0, Math.round(raw.duration));
    } else if (
      joinDate &&
      leaveDate &&
      !Number.isNaN(joinDate.getTime()) &&
      !Number.isNaN(leaveDate.getTime())
    ) {
      durationSeconds = Math.max(
        0,
        Math.round((leaveDate.getTime() - joinDate.getTime()) / 1000),
      );
    }

    const session: AttendanceSessionEntry = {
      joinTime:
        joinDate && !Number.isNaN(joinDate.getTime())
          ? joinDate.toISOString()
          : "",
      leaveTime:
        leaveDate && !Number.isNaN(leaveDate.getTime())
          ? leaveDate.toISOString()
          : "",
      durationSeconds,
      durationMinutes: Number((durationSeconds / 60).toFixed(2)),
    };

    const match = matchParticipantToRegistration(
      { registrantId, name: rawName, email: rawEmail },
      registrations,
    );

    if (match.registration) {
      const userId = match.registration.userId;
      const existing = matchedMap.get(userId);
      if (existing) {
        existing.aggregate.totalDurationSeconds += durationSeconds;
        existing.aggregate.totalDurationMinutes = Number(
          (existing.aggregate.totalDurationSeconds / 60).toFixed(2),
        );
        existing.aggregate.sessionCount += 1;
        existing.aggregate.sessions.push(session);
        if (joinDate && !Number.isNaN(joinDate.getTime())) {
          if (
            !existing.aggregate.firstJoinedAt ||
            joinDate < existing.aggregate.firstJoinedAt
          ) {
            existing.aggregate.firstJoinedAt = joinDate;
          }
        }
        if (leaveDate && !Number.isNaN(leaveDate.getTime())) {
          if (
            !existing.aggregate.lastLeftAt ||
            leaveDate > existing.aggregate.lastLeftAt
          ) {
            existing.aggregate.lastLeftAt = leaveDate;
          }
        }
        if (
          matchedPriority[match.matchedBy] > matchedPriority[existing.matchedBy]
        ) {
          existing.matchedBy = match.matchedBy;
        }
        if (!existing.aggregate.registrantId && registrantId) {
          existing.aggregate.registrantId = registrantId;
        }
        if (!existing.aggregate.email && rawEmail) {
          existing.aggregate.email = rawEmail;
        }
      } else {
        matchedMap.set(userId, {
          userId,
          participantRole: match.registration.participantRole,
          matchedBy: match.matchedBy,
          aggregate: {
            key: userId,
            registrantId,
            name: rawName || match.registration.zoomRegisteredName,
            normalizedName,
            email: rawEmail,
            totalDurationSeconds: durationSeconds,
            totalDurationMinutes: Number((durationSeconds / 60).toFixed(2)),
            firstJoinedAt:
              joinDate && !Number.isNaN(joinDate.getTime()) ? joinDate : null,
            lastLeftAt:
              leaveDate && !Number.isNaN(leaveDate.getTime())
                ? leaveDate
                : null,
            sessionCount: 1,
            sessions: [session],
          },
        });
      }
    } else {
      const guestKey = registrantId
        ? `reg:${registrantId}`
        : rawEmail
          ? `email:${rawEmail}`
          : `name:${normalizedName || "unknown"}`;
      const existing = unmatchedMap.get(guestKey);
      if (existing) {
        existing.totalDurationSeconds += durationSeconds;
        existing.totalDurationMinutes = Number(
          (existing.totalDurationSeconds / 60).toFixed(2),
        );
        existing.sessionCount += 1;
        existing.sessions.push(session);
        if (joinDate && !Number.isNaN(joinDate.getTime())) {
          if (!existing.firstJoinedAt || joinDate < existing.firstJoinedAt) {
            existing.firstJoinedAt = joinDate;
          }
        }
        if (leaveDate && !Number.isNaN(leaveDate.getTime())) {
          if (!existing.lastLeftAt || leaveDate > existing.lastLeftAt) {
            existing.lastLeftAt = leaveDate;
          }
        }
      } else {
        unmatchedMap.set(guestKey, {
          key: guestKey,
          registrantId,
          name: rawName || "Unknown Guest",
          normalizedName,
          email: rawEmail,
          totalDurationSeconds: durationSeconds,
          totalDurationMinutes: Number((durationSeconds / 60).toFixed(2)),
          firstJoinedAt:
            joinDate && !Number.isNaN(joinDate.getTime()) ? joinDate : null,
          lastLeftAt:
            leaveDate && !Number.isNaN(leaveDate.getTime()) ? leaveDate : null,
          sessionCount: 1,
          sessions: [session],
        });
      }
    }
  }

  return {
    matched: [...matchedMap.values()],
    unmatched: [...unmatchedMap.values()],
  };
}

export function computeAttendanceMetrics(
  totalDurationSeconds: number,
  baseDurationMinutes: number,
  minAttendancePercent = 75,
): {
  totalDurationMinutes: number;
  attendancePercent: number;
  status: "present" | "partial" | "absent";
} {
  const safeSeconds = Math.max(0, totalDurationSeconds);
  const totalDurationMinutes = Number((safeSeconds / 60).toFixed(2));
  const safeBase = baseDurationMinutes > 0 ? baseDurationMinutes : 1;
  const attendancePercent = Math.min(
    100,
    Math.round((totalDurationMinutes / safeBase) * 100),
  );

  let status: "present" | "partial" | "absent";
  if (safeSeconds === 0 || totalDurationMinutes === 0) {
    status = "absent";
  } else if (attendancePercent >= minAttendancePercent) {
    status = "present";
  } else {
    status = "partial";
  }

  return { totalDurationMinutes, attendancePercent, status };
}

/** Strips any secrets or download_token query params from Zoom URLs before exposing to clients. */
export function stripZoomTokenFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("access_token");
    parsed.searchParams.delete("download_token");
    return parsed.toString();
  } catch {
    return url;
  }
}

export function sanitizeRecordingForClient<
  T extends {
    id: string;
    meetingId: string;
    source: string;
    title: string;
    recordingType: string | null;
    fileType: string;
    fileSizeBytes: bigint | null;
    durationSeconds: number | null;
    recordingStart: Date | null;
    recordingEnd: Date | null;
    storageMode: string;
    status: string;
    syncedAt: Date;
    createdAt: Date;
    playUrl?: string | null;
    downloadUrl?: string | null;
    storageKey?: string | null;
  },
>(recording: T) {
  return {
    id: recording.id,
    meetingId: recording.meetingId,
    source: recording.source,
    title: recording.title,
    recordingType: recording.recordingType,
    fileType: recording.fileType,
    fileSizeBytes:
      recording.fileSizeBytes !== null ? Number(recording.fileSizeBytes) : null,
    durationSeconds: recording.durationSeconds,
    recordingStart: recording.recordingStart,
    recordingEnd: recording.recordingEnd,
    storageMode: recording.storageMode,
    status: recording.status,
    syncedAt: recording.syncedAt,
    createdAt: recording.createdAt,
    // Always route playback through the access-controlled backend stream endpoint
    streamUrl: `/api/zoom/recordings/${recording.id}/stream`,
  };
}
