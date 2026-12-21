export interface MeetingFormValues {
  title: string;
  description: string;
  startTime: string; // datetime-local value e.g. "2026-06-15T18:30"
  duration: number;
  timezone: string;
  autoRecording: "cloud" | "none";
  studentIds: string[];
  mentorIds: string[];
  groupIds: string[];
  useAlternativeHostForMentors: boolean;
}

export interface MeetingFormErrors {
  title?: string;
  startTime?: string;
  duration?: string;
  timezone?: string;
}

export const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Asia/Singapore",
  "Asia/Dubai",
] as const;

export function validateMeetingForm(values: MeetingFormValues): {
  valid: boolean;
  errors: MeetingFormErrors;
} {
  const errors: MeetingFormErrors = {};

  if (!values.title.trim()) {
    errors.title = "Meeting title is required";
  } else if (values.title.trim().length > 200) {
    errors.title = "Meeting title must be 200 characters or fewer";
  }

  if (!values.startTime.trim()) {
    errors.startTime = "Date and time are required";
  }

  if (
    !Number.isFinite(values.duration) ||
    values.duration < 5 ||
    values.duration > 1440
  ) {
    errors.duration = "Duration must be between 5 and 1440 minutes";
  }

  if (!values.timezone.trim()) {
    errors.timezone = "Timezone is required";
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

export interface PopupTabLike {
  location: { href: string };
  close: () => void;
}

/**
 * Popup-blocker-safe helper: opens a blank tab SYNCHRONOUSLY inside the click
 * handler, awaits the authorized Zoom URL, and navigates the tab (or closes it
 * on error).
 */
export async function openZoomUrlSafely(opts: {
  openTab: () => PopupTabLike | null;
  fetchUrl: () => Promise<string>;
  onError: (message: string) => void;
}): Promise<{ ok: boolean; url?: string }> {
  // MUST execute synchronously inside the user gesture handler
  const tab = opts.openTab();

  try {
    const url = await opts.fetchUrl();
    if (!url) {
      throw new Error("Zoom URL was empty");
    }
    if (tab) {
      tab.location.href = url;
    } else if (typeof window !== "undefined") {
      window.location.href = url;
    }
    return { ok: true, url };
  } catch (err) {
    if (tab) {
      try {
        tab.close();
      } catch {
        // Ignore cross-origin close errors
      }
    }
    const message =
      err instanceof Error ? err.message : "Failed to open Zoom meeting";
    opts.onError(message);
    return { ok: false };
  }
}

export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) {
    return "0 min";
  }
  const rounded = Math.round(minutes * 10) / 10;
  return `${rounded} min`;
}

export function formatMeetingDateTime(
  value: Date | string,
  timezone = "Asia/Kolkata",
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Invalid date";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function toDateTimeLocalValue(
  value: Date | string,
  timezone = "Asia/Kolkata",
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(date);
    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? "00";
    const hour = get("hour") === "24" ? "00" : get("hour");
    return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
  } catch {
    return date.toISOString().slice(0, 16);
  }
}

export function buildAttendanceCsv(
  rows: Array<{
    name: string;
    username: string;
    email: string | null;
    participantRole: string | null;
    totalDurationMinutes: number;
    attendancePercent: number;
    sessionCount: number;
    status: string;
    matchedBy: string;
  }>,
): string {
  const escape = (v: string | number | null | undefined) => {
    const s = String(v ?? "");
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = [
    "Name",
    "Username",
    "Email",
    "Role",
    "Minutes Stayed",
    "Attendance %",
    "Sessions",
    "Status",
    "Matched By",
  ].join(",");
  const lines = rows.map((r) =>
    [
      escape(r.name),
      escape(r.username),
      escape(r.email),
      escape(r.participantRole),
      escape(r.totalDurationMinutes),
      escape(r.attendancePercent),
      escape(r.sessionCount),
      escape(r.status),
      escape(r.matchedBy),
    ].join(","),
  );
  return [header, ...lines].join("\n");
}
