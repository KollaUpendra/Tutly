import type { Db } from "@tutly/db";
import { createLogger } from "@tutly/logger";

import {
  ZoomApiError,
  getPastMeetingDetailsApi,
  listMeetingRecordingsApi,
  listPastMeetingParticipantsApi,
  type FetchLike,
  type ZoomRecordingFile,
} from "./client";
import { getZoomConfig, type ZoomConfig } from "./config";
import {
  buildZoomRecordingStorageKey,
  inferContentType,
  streamToS3Multipart,
} from "./storage";
import { getValidZoomAccessToken } from "./tokens";
import {
  aggregateParticipantSessions,
  computeAttendanceMetrics,
  stripZoomTokenFromUrl,
} from "./utils";

const logger = createLogger("api:zoom:sync");

export interface SyncDeps {
  config?: ZoomConfig;
  fetchFn?: FetchLike;
  getAccessToken?: (instructorId: string) => Promise<string>;
  uploadStreamFn?: typeof streamToS3Multipart;
}

function defaultTokenGetter(db: Db, deps: SyncDeps) {
  return (
    deps.getAccessToken ??
    ((instructorId: string) =>
      getValidZoomAccessToken(db, instructorId, {
        config: deps.config,
        fetchFn: deps.fetchFn,
      }))
  );
}

/**
 * Syncs exact attendance (including multi-session join/leave aggregation and
 * minutes stayed) from Zoom's past meeting APIs into `ZoomMeetingAttendance`.
 */
export async function syncMeetingAttendance(
  db: Db,
  meetingId: string,
  deps: SyncDeps = {},
): Promise<{
  meetingId: string;
  syncedCount: number;
  absentCount: number;
  unmatchedCount: number;
  actualDurationMinutes: number | null;
}> {
  const config = deps.config ?? getZoomConfig();
  const fetchFn = deps.fetchFn ?? fetch;
  const getToken = defaultTokenGetter(db, deps);

  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
    include: {
      instructor: { select: { id: true, email: true, name: true } },
      registrations: {
        include: {
          user: { select: { id: true, email: true, name: true, username: true } },
        },
      },
    },
  });

  if (!meeting) {
    throw new Error(`Meeting ${meetingId} not found`);
  }

  const connection = await db.zoomConnection.findUnique({
    where: { instructorId: meeting.instructorId },
    select: { zoomEmail: true },
  });

  try {
    const accessToken = await getToken(meeting.instructorId);
    const identifier = meeting.zoomMeetingUuid ?? meeting.zoomMeetingId;

    // Fetch past meeting metadata if available (for actual start/end/duration)
    let actualStartTime: Date | null = meeting.actualStartTime;
    let actualEndTime: Date | null = meeting.actualEndTime;
    let actualDurationMinutes: number | null = meeting.actualDurationMinutes;
    let resolvedUuid = meeting.zoomMeetingUuid;

    try {
      const details = await getPastMeetingDetailsApi(
        accessToken,
        identifier,
        fetchFn,
      );
      if (details.uuid) resolvedUuid = details.uuid;
      if (details.start_time) actualStartTime = new Date(details.start_time);
      if (details.end_time) actualEndTime = new Date(details.end_time);
      if (typeof details.duration === "number" && details.duration > 0) {
        actualDurationMinutes = details.duration;
      } else if (actualStartTime && actualEndTime) {
        actualDurationMinutes = Number(
          (
            (actualEndTime.getTime() - actualStartTime.getTime()) /
            60000
          ).toFixed(2),
        );
      }
    } catch (err) {
      // Details endpoint may briefly lag; proceed with participants sync
      logger.warn(
        { meetingId, err: err instanceof Error ? err.message : String(err) },
        "Could not fetch past meeting details; using planned duration fallback",
      );
    }

    const rawParticipants = await listPastMeetingParticipantsApi(
      accessToken,
      resolvedUuid ?? identifier,
      fetchFn,
    );

    const matchableRegs = meeting.registrations.map((r) => ({
      userId: r.userId,
      participantRole: r.participantRole,
      zoomRegistrantId: r.zoomRegistrantId,
      zoomRegisteredName: r.zoomRegisteredName,
      email: r.user.email,
    }));

    const { matched, unmatched } = aggregateParticipantSessions(
      rawParticipants,
      {
        hostEmail: connection?.zoomEmail ?? meeting.instructor.email,
        hostName: meeting.instructor.name,
        registrations: matchableRegs,
      },
    );

    const baseDurationMinutes =
      actualDurationMinutes && actualDurationMinutes > 0
        ? actualDurationMinutes
        : meeting.duration;

    const syncedAt = new Date();
    const matchedUserIds = new Set<string>();

    // Upsert matched participants (preserving manual overrides)
    for (const entry of matched) {
      matchedUserIds.add(entry.userId);
      const existing = await db.zoomMeetingAttendance.findUnique({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId: entry.userId,
          },
        },
        select: { id: true, source: true },
      });

      if (existing?.source === "manual") {
        continue;
      }

      const metrics = computeAttendanceMetrics(
        entry.aggregate.totalDurationSeconds,
        baseDurationMinutes,
        config.minAttendancePercent,
      );

      await db.zoomMeetingAttendance.upsert({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId: entry.userId,
          },
        },
        create: {
          meetingId: meeting.id,
          userId: entry.userId,
          participantRole: entry.participantRole,
          source: "zoom_auto",
          totalDurationMinutes: metrics.totalDurationMinutes,
          totalDurationSeconds: entry.aggregate.totalDurationSeconds,
          meetingDurationMinutes: baseDurationMinutes,
          attendancePercent: metrics.attendancePercent,
          status: metrics.status,
          firstJoinedAt: entry.aggregate.firstJoinedAt,
          lastLeftAt: entry.aggregate.lastLeftAt,
          sessionCount: entry.aggregate.sessionCount,
          sessions: entry.aggregate.sessions as never,
          matchedBy: entry.matchedBy,
          rawZoomUserName: entry.aggregate.name,
          rawZoomEmail: entry.aggregate.email,
          syncedAt,
        },
        update: {
          participantRole: entry.participantRole,
          totalDurationMinutes: metrics.totalDurationMinutes,
          totalDurationSeconds: entry.aggregate.totalDurationSeconds,
          meetingDurationMinutes: baseDurationMinutes,
          attendancePercent: metrics.attendancePercent,
          status: metrics.status,
          firstJoinedAt: entry.aggregate.firstJoinedAt,
          lastLeftAt: entry.aggregate.lastLeftAt,
          sessionCount: entry.aggregate.sessionCount,
          sessions: entry.aggregate.sessions as never,
          matchedBy: entry.matchedBy,
          rawZoomUserName: entry.aggregate.name,
          rawZoomEmail: entry.aggregate.email,
          syncedAt,
        },
      });
    }

    // Mark assigned users who never joined as absent (preserving manual overrides)
    let absentCount = 0;
    const assignedRoleMap = new Map<string, "student" | "mentor">();
    for (const sid of meeting.studentIds) assignedRoleMap.set(sid, "student");
    for (const mid of meeting.mentorIds) assignedRoleMap.set(mid, "mentor");
    for (const reg of meeting.registrations) {
      assignedRoleMap.set(reg.userId, reg.participantRole);
    }

    for (const [userId, participantRole] of assignedRoleMap.entries()) {
      if (matchedUserIds.has(userId)) continue;
      absentCount += 1;

      const existing = await db.zoomMeetingAttendance.findUnique({
        where: {
          meetingId_userId: { meetingId: meeting.id, userId },
        },
        select: { id: true, source: true },
      });
      if (existing?.source === "manual") continue;

      await db.zoomMeetingAttendance.upsert({
        where: {
          meetingId_userId: { meetingId: meeting.id, userId },
        },
        create: {
          meetingId: meeting.id,
          userId,
          participantRole,
          source: "zoom_auto",
          totalDurationMinutes: 0,
          totalDurationSeconds: 0,
          meetingDurationMinutes: baseDurationMinutes,
          attendancePercent: 0,
          status: "absent",
          firstJoinedAt: null,
          lastLeftAt: null,
          sessionCount: 0,
          sessions: [] as never,
          matchedBy: "unmatched",
          syncedAt,
        },
        update: {
          participantRole,
          totalDurationMinutes: 0,
          totalDurationSeconds: 0,
          meetingDurationMinutes: baseDurationMinutes,
          attendancePercent: 0,
          status: "absent",
          firstJoinedAt: null,
          lastLeftAt: null,
          sessionCount: 0,
          sessions: [] as never,
          matchedBy: "unmatched",
          syncedAt,
        },
      });
    }

    // Replace previous unmatched guest audit rows on re-sync
    await db.zoomMeetingAttendance.deleteMany({
      where: {
        meetingId: meeting.id,
        userId: null,
        source: "zoom_auto",
      },
    });

    for (const guest of unmatched) {
      const metrics = computeAttendanceMetrics(
        guest.totalDurationSeconds,
        baseDurationMinutes,
        config.minAttendancePercent,
      );
      await db.zoomMeetingAttendance.create({
        data: {
          meetingId: meeting.id,
          userId: null,
          participantRole: null,
          source: "zoom_auto",
          totalDurationMinutes: metrics.totalDurationMinutes,
          totalDurationSeconds: guest.totalDurationSeconds,
          meetingDurationMinutes: baseDurationMinutes,
          attendancePercent: metrics.attendancePercent,
          status: metrics.status,
          firstJoinedAt: guest.firstJoinedAt,
          lastLeftAt: guest.lastLeftAt,
          sessionCount: guest.sessionCount,
          sessions: guest.sessions as never,
          matchedBy: "unmatched",
          rawZoomUserName: guest.name,
          rawZoomEmail: guest.email,
          syncedAt,
        },
      });
    }

    await db.zoomMeeting.update({
      where: { id: meeting.id },
      data: {
        zoomMeetingUuid: resolvedUuid ?? meeting.zoomMeetingUuid,
        actualStartTime,
        actualEndTime,
        actualDurationMinutes,
        attendanceSyncedAt: syncedAt,
        attendanceSyncStatus: "synced",
        status: meeting.status === "scheduled" ? "completed" : meeting.status,
      },
    });

    return {
      meetingId: meeting.id,
      syncedCount: matched.length,
      absentCount,
      unmatchedCount: unmatched.length,
      actualDurationMinutes,
    };
  } catch (err) {
    logger.error(
      { meetingId, err: err instanceof Error ? err.message : String(err) },
      "Attendance sync failed",
    );
    await db.zoomMeeting
      .update({
        where: { id: meetingId },
        data: { attendanceSyncStatus: "failed" },
      })
      .catch(() => undefined);
    throw err;
  }
}

function recordingDurationSeconds(file: ZoomRecordingFile): number | null {
  if (!file.recording_start || !file.recording_end) return null;
  const start = new Date(file.recording_start).getTime();
  const end = new Date(file.recording_end).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  return Math.round((end - start) / 1000);
}

/**
 * Persists recording files from either a `recording.completed` webhook payload
 * or a `GET /v2/meetings/{id}/recordings` response, idempotently by
 * `zoomRecordingId`. Never stores or exposes raw `download_token` values.
 */
export async function syncMeetingRecordingFiles(
  db: Db,
  params: {
    meetingId: string;
    zoomMeetingUuid?: string | null;
    recordingFiles: ZoomRecordingFile[];
    webhookDownloadToken?: string | null;
  },
  deps: SyncDeps = {},
): Promise<{ syncedCount: number; failedCount: number }> {
  const config = deps.config ?? getZoomConfig();
  const fetchFn = deps.fetchFn ?? fetch;
  const uploadStreamFn = deps.uploadStreamFn ?? streamToS3Multipart;
  const getToken = defaultTokenGetter(db, deps);

  const meeting = await db.zoomMeeting.findUnique({
    where: { id: params.meetingId },
    select: {
      id: true,
      title: true,
      instructorId: true,
      zoomMeetingUuid: true,
    },
  });
  if (!meeting) {
    throw new Error(`Meeting ${params.meetingId} not found`);
  }

  await db.zoomMeeting.update({
    where: { id: meeting.id },
    data: { recordingSyncStatus: "syncing" },
  });

  // Prioritize MP4 video files first, then audio/transcript/chat metadata
  const sortedFiles = [...params.recordingFiles].sort((a, b) => {
    const rank = (f: ZoomRecordingFile) =>
      f.file_type.toUpperCase() === "MP4" ? 0 : 1;
    return rank(a) - rank(b);
  });

  let syncedCount = 0;
  let failedCount = 0;
  const syncedAt = new Date();

  for (const file of sortedFiles) {
    if (!file.id) continue;

    // Skip if already synced and ready (idempotent webhook replay protection)
    const existing = await db.zoomMeetingRecording.findUnique({
      where: { zoomRecordingId: file.id },
      select: { id: true, status: true, storageMode: true, storageKey: true },
    });
    if (
      existing &&
      existing.status === "ready" &&
      (config.recordingStorageMode !== "download_to_storage" ||
        existing.storageMode === "stored_file")
    ) {
      syncedCount += 1;
      continue;
    }

    const normalizedFileType = (file.file_type || "MP4").toUpperCase();
    const label = file.recording_type
      ? `${meeting.title} (${file.recording_type.replace(/_/g, " ")})`
      : meeting.title;

    let storageMode: "zoom_url" | "stored_file" = "zoom_url";
    let storageKey: string | null = existing?.storageKey ?? null;
    let status: "ready" | "processing" | "failed" = "ready";

    // Sanitized URLs only — never persist download_token query params
    const cleanPlayUrl = stripZoomTokenFromUrl(file.play_url);
    const cleanDownloadUrl = stripZoomTokenFromUrl(file.download_url);

    if (
      config.recordingStorageMode === "download_to_storage" &&
      normalizedFileType === "MP4" &&
      file.download_url
    ) {
      try {
        let downloadRes: Response;
        if (params.webhookDownloadToken) {
          const url = new URL(file.download_url);
          url.searchParams.set("access_token", params.webhookDownloadToken);
          downloadRes = await fetchFn(url.toString());
        } else {
          const accessToken = await getToken(meeting.instructorId);
          downloadRes = await fetchFn(file.download_url, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
        }

        if (!downloadRes.ok || !downloadRes.body) {
          throw new Error(
            `Zoom recording download failed (${downloadRes.status})`,
          );
        }

        const key = buildZoomRecordingStorageKey(
          meeting.id,
          file.id,
          normalizedFileType,
        );
        await uploadStreamFn({
          key,
          contentType: inferContentType(normalizedFileType),
          body: downloadRes.body,
        });

        storageMode = "stored_file";
        storageKey = key;
        status = "ready";
      } catch (err) {
        logger.error(
          {
            meetingId: meeting.id,
            zoomRecordingId: file.id,
            err: err instanceof Error ? err.message : String(err),
          },
          "Failed mirroring Zoom recording to storage",
        );
        status = "failed";
        failedCount += 1;
      }
    }

    await db.zoomMeetingRecording.upsert({
      where: { zoomRecordingId: file.id },
      create: {
        meetingId: meeting.id,
        instructorId: meeting.instructorId,
        source: "zoom_cloud",
        zoomRecordingId: file.id,
        zoomMeetingUuid: params.zoomMeetingUuid ?? meeting.zoomMeetingUuid,
        title: label,
        recordingType: file.recording_type ?? null,
        fileType: normalizedFileType,
        fileSizeBytes:
          typeof file.file_size === "number" ? BigInt(file.file_size) : null,
        durationSeconds: recordingDurationSeconds(file),
        recordingStart: file.recording_start
          ? new Date(file.recording_start)
          : null,
        recordingEnd: file.recording_end ? new Date(file.recording_end) : null,
        storageMode,
        storageKey,
        playUrl: cleanPlayUrl,
        downloadUrl: cleanDownloadUrl,
        status,
        syncedAt,
      },
      update: {
        zoomMeetingUuid: params.zoomMeetingUuid ?? meeting.zoomMeetingUuid,
        title: label,
        recordingType: file.recording_type ?? null,
        fileType: normalizedFileType,
        fileSizeBytes:
          typeof file.file_size === "number" ? BigInt(file.file_size) : null,
        durationSeconds: recordingDurationSeconds(file),
        recordingStart: file.recording_start
          ? new Date(file.recording_start)
          : null,
        recordingEnd: file.recording_end ? new Date(file.recording_end) : null,
        storageMode,
        storageKey,
        playUrl: cleanPlayUrl,
        downloadUrl: cleanDownloadUrl,
        status,
        syncedAt,
      },
    });

    if (status === "ready") syncedCount += 1;
  }

  const nextRecordingSyncStatus =
    sortedFiles.length === 0
      ? "none"
      : failedCount > 0 && syncedCount === 0
        ? "failed"
        : "synced";

  await db.zoomMeeting.update({
    where: { id: meeting.id },
    data: {
      zoomMeetingUuid: params.zoomMeetingUuid ?? meeting.zoomMeetingUuid,
      recordingSyncStatus: nextRecordingSyncStatus,
    },
  });

  return { syncedCount, failedCount };
}

/**
 * Manual / fallback API sync: calls `GET /v2/meetings/{zoomMeetingIdOrUuid}/recordings`
 * and persists all recording files idempotently.
 */
export async function syncMeetingRecordings(
  db: Db,
  meetingId: string,
  deps: SyncDeps = {},
): Promise<{ syncedCount: number; failedCount: number }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const getToken = defaultTokenGetter(db, deps);

  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
    select: {
      id: true,
      instructorId: true,
      zoomMeetingId: true,
      zoomMeetingUuid: true,
    },
  });

  if (!meeting) {
    throw new Error(`Meeting ${meetingId} not found`);
  }

  try {
    const accessToken = await getToken(meeting.instructorId);
    const identifier = meeting.zoomMeetingUuid ?? meeting.zoomMeetingId;
    const data = await listMeetingRecordingsApi(
      accessToken,
      identifier,
      fetchFn,
    );
    const files = Array.isArray(data.recording_files)
      ? data.recording_files
      : [];

    return await syncMeetingRecordingFiles(
      db,
      {
        meetingId: meeting.id,
        zoomMeetingUuid: data.uuid ?? meeting.zoomMeetingUuid,
        recordingFiles: files,
      },
      deps,
    );
  } catch (err) {
    // Zoom returns 404 (code 3301) when no cloud recording exists yet
    if (err instanceof ZoomApiError && err.status === 404) {
      await db.zoomMeeting.update({
        where: { id: meetingId },
        data: { recordingSyncStatus: "none" },
      });
      return { syncedCount: 0, failedCount: 0 };
    }

    logger.error(
      { meetingId, err: err instanceof Error ? err.message : String(err) },
      "Recording sync failed",
    );
    await db.zoomMeeting
      .update({
        where: { id: meetingId },
        data: { recordingSyncStatus: "failed" },
      })
      .catch(() => undefined);
    throw err;
  }
}
