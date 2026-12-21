import { TRPCError } from "@trpc/server";

import type { Db } from "@tutly/db";
import { createLogger } from "@tutly/logger";

import {
  ZoomApiError,
  addZoomRegistrantApi,
  buildZoomAuthorizeUrl,
  createZoomMeetingApi,
  deleteZoomMeetingApi,
  deleteZoomRegistrantApi,
  exchangeZoomAuthCode,
  getZoomCurrentUser,
  getZoomMeetingApi,
  updateZoomMeetingApi,
  type FetchLike,
  type ZoomRecordingFile,
} from "./client";
import { getZoomConfig } from "./config";
import {
  computeZoomValidationToken,
  encryptZoomToken,
  generateOAuthState,
  verifyZoomWebhookSignature,
} from "./crypto";
import {
  deleteStoredRecordingObject,
  getRecordingSignedUrl,
} from "./storage";
import {
  syncMeetingAttendance,
  syncMeetingRecordingFiles,
  syncMeetingRecordings,
  type SyncDeps,
} from "./sync";
import {
  ZoomReauthRequiredError,
  consumeOAuthState,
  getValidZoomAccessToken,
} from "./tokens";
import {
  buildZoomRegistrantName,
  sanitizeRecordingForClient,
  toUtcFromTimezone,
  toZoomStartTimeIso,
} from "./utils";

const logger = createLogger("api:zoom:service");

const OAUTH_STATE_TTL_MS = 5 * 60 * 1000;

export interface ZoomServiceDeps extends SyncDeps {
  now?: () => Date;
  runBackground?: (task: () => Promise<void>) => void;
}

function defaultRunBackground(task: () => Promise<void>) {
  void task().catch((err) => {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Background Zoom sync task failed",
    );
  });
}

function getTokenGetter(db: Db, deps: ZoomServiceDeps) {
  return (
    deps.getAccessToken ??
    ((instructorId: string) =>
      getValidZoomAccessToken(db, instructorId, {
        config: deps.config,
        fetchFn: deps.fetchFn,
        now: deps.now,
      }))
  );
}

function isStaffRole(role: string): boolean {
  return role === "INSTRUCTOR" || role === "ADMIN" || role === "SUPER_ADMIN";
}

function mapZoomErrorToTRPC(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  if (err instanceof ZoomReauthRequiredError) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
  }
  if (err instanceof ZoomApiError) {
    return new TRPCError({
      code: err.status === 401 ? "UNAUTHORIZED" : "BAD_REQUEST",
      message: err.message,
    });
  }
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: err instanceof Error ? err.message : "Zoom integration error",
  });
}

/* -------------------------------------------------------------------------- */
/* OAuth Connection                                                           */
/* -------------------------------------------------------------------------- */

export async function createZoomOAuthConnectUrl(
  db: Db,
  user: { id: string; role: string },
  deps: ZoomServiceDeps = {},
): Promise<{ url: string }> {
  if (!isStaffRole(user.role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only instructors can connect a Zoom account",
    });
  }

  const config = deps.config ?? getZoomConfig();
  const now = deps.now ?? (() => new Date());
  const { rawState, stateHash } = generateOAuthState();

  await db.zoomOAuthState.create({
    data: {
      stateHash,
      userId: user.id,
      expiresAt: new Date(now().getTime() + OAUTH_STATE_TTL_MS),
    },
  });

  const url = buildZoomAuthorizeUrl(rawState, config);
  return { url };
}

export async function handleZoomOAuthCallback(
  db: Db,
  params: { code?: string | null; state?: string | null; error?: string | null },
  deps: ZoomServiceDeps = {},
): Promise<{ instructorId: string; zoomEmail: string | null }> {
  if (params.error) {
    throw new Error(`Zoom authorization denied: ${params.error}`);
  }
  if (!params.code) {
    throw new Error("Missing Zoom authorization code");
  }

  const config = deps.config ?? getZoomConfig();
  const fetchFn: FetchLike = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => new Date());

  const { userId } = await consumeOAuthState(db, params.state, now());
  const tokens = await exchangeZoomAuthCode(params.code, { config, fetchFn });
  const zoomUser = await getZoomCurrentUser(tokens.access_token, fetchFn);
  const expiresAt = new Date(now().getTime() + (tokens.expires_in ?? 3600) * 1000);

  await db.zoomConnection.upsert({
    where: { instructorId: userId },
    create: {
      instructorId: userId,
      zoomUserId: zoomUser.id,
      zoomEmail: zoomUser.email ?? null,
      zoomAccountType: zoomUser.type ?? 1,
      accessTokenEncrypted: encryptZoomToken(
        tokens.access_token,
        config.encryptionKeyHex,
      ),
      refreshTokenEncrypted: encryptZoomToken(
        tokens.refresh_token,
        config.encryptionKeyHex,
      ),
      expiresAt,
      status: "connected",
    },
    update: {
      zoomUserId: zoomUser.id,
      zoomEmail: zoomUser.email ?? null,
      zoomAccountType: zoomUser.type ?? 1,
      accessTokenEncrypted: encryptZoomToken(
        tokens.access_token,
        config.encryptionKeyHex,
      ),
      refreshTokenEncrypted: encryptZoomToken(
        tokens.refresh_token,
        config.encryptionKeyHex,
      ),
      expiresAt,
      status: "connected",
    },
  });

  return { instructorId: userId, zoomEmail: zoomUser.email ?? null };
}

export async function getZoomConnectionStatus(db: Db, instructorId: string) {
  const connection = await db.zoomConnection.findUnique({
    where: { instructorId },
    select: {
      id: true,
      zoomUserId: true,
      zoomEmail: true,
      zoomAccountType: true,
      status: true,
      expiresAt: true,
      updatedAt: true,
    },
  });

  const config = getZoomConfig();

  if (!connection) {
    return {
      connected: false,
      status: "disconnected" as const,
      zoomEmail: null,
      zoomUserId: null,
      zoomAccountType: null,
      altHostEnabledByEnv: config.enableAltHostForMentors,
      storageMode: config.recordingStorageMode,
      minAttendancePercent: config.minAttendancePercent,
    };
  }

  return {
    connected: connection.status === "connected",
    status: connection.status,
    zoomEmail: connection.zoomEmail,
    zoomUserId: connection.zoomUserId,
    zoomAccountType: connection.zoomAccountType,
    expiresAt: connection.expiresAt,
    updatedAt: connection.updatedAt,
    altHostEnabledByEnv: config.enableAltHostForMentors,
    storageMode: config.recordingStorageMode,
    minAttendancePercent: config.minAttendancePercent,
  };
}

export async function disconnectZoomConnection(
  db: Db,
  instructorId: string,
): Promise<{ disconnected: true }> {
  await db.zoomConnection.deleteMany({
    where: { instructorId },
  });
  return { disconnected: true };
}

/* -------------------------------------------------------------------------- */
/* Participant Resolution & Registration Helpers                              */
/* -------------------------------------------------------------------------- */

async function expandParticipantIds(
  db: Db,
  input: { studentIds: string[]; mentorIds: string[]; groupIds: string[] },
): Promise<{ studentIds: string[]; mentorIds: string[] }> {
  const studentSet = new Set(input.studentIds);
  const mentorSet = new Set(input.mentorIds);

  if (input.groupIds.length > 0) {
    // Support both ChatGroup IDs and Course IDs seamlessly
    const chatMembers = await db.groupMember.findMany({
      where: { groupId: { in: input.groupIds } },
      select: { user: { select: { id: true, role: true } } },
    });
    for (const m of chatMembers) {
      if (m.user.role === "MENTOR") mentorSet.add(m.user.id);
      else if (m.user.role === "STUDENT") studentSet.add(m.user.id);
    }

    const enrollments = await db.enrolledUsers.findMany({
      where: { courseId: { in: input.groupIds } },
      select: {
        user: { select: { id: true, role: true } },
        mentor: { select: { id: true, role: true } },
      },
    });
    for (const e of enrollments) {
      if (e.user.role === "STUDENT") studentSet.add(e.user.id);
      if (e.mentor && e.mentor.role === "MENTOR") mentorSet.add(e.mentor.id);
    }
  }

  // If someone is assigned as a mentor, ensure they aren't duplicated as student
  for (const mid of mentorSet) {
    studentSet.delete(mid);
  }

  return {
    studentIds: [...studentSet],
    mentorIds: [...mentorSet],
  };
}

async function registerUsersForMeeting(
  db: Db,
  params: {
    meetingId: string;
    zoomMeetingId: string;
    accessToken: string;
    users: Array<{
      id: string;
      name: string;
      username: string;
      email: string | null;
      participantRole: "student" | "mentor";
    }>;
  },
  deps: ZoomServiceDeps,
) {
  const config = deps.config ?? getZoomConfig();
  const fetchFn: FetchLike = deps.fetchFn ?? fetch;

  let approved = 0;
  let failed = 0;

  for (const user of params.users) {
    const displayName = user.name || user.username;
    let registrantName: ReturnType<typeof buildZoomRegistrantName>;

    try {
      registrantName = buildZoomRegistrantName(
        displayName,
        user.participantRole,
        config.singleWordLastNameFallback,
      );
    } catch (err) {
      failed += 1;
      await db.zoomMeetingRegistration.upsert({
        where: {
          meetingId_userId: { meetingId: params.meetingId, userId: user.id },
        },
        create: {
          meetingId: params.meetingId,
          userId: user.id,
          participantRole: user.participantRole,
          zoomRegisteredName: displayName.trim() || user.username,
          registrationStatus: "failed",
          lastError: err instanceof Error ? err.message : String(err),
        },
        update: {
          participantRole: user.participantRole,
          zoomRegisteredName: displayName.trim() || user.username,
          registrationStatus: "failed",
          lastError: err instanceof Error ? err.message : String(err),
        },
      });
      continue;
    }

    if (!user.email) {
      failed += 1;
      await db.zoomMeetingRegistration.upsert({
        where: {
          meetingId_userId: { meetingId: params.meetingId, userId: user.id },
        },
        create: {
          meetingId: params.meetingId,
          userId: user.id,
          participantRole: user.participantRole,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "failed",
          lastError: "User has no email address required by Zoom registration",
        },
        update: {
          participantRole: user.participantRole,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "failed",
          lastError: "User has no email address required by Zoom registration",
        },
      });
      continue;
    }

    try {
      const res = await addZoomRegistrantApi(
        params.accessToken,
        params.zoomMeetingId,
        {
          first_name: registrantName.first_name,
          last_name: registrantName.last_name,
          email: user.email,
        },
        fetchFn,
      );

      approved += 1;
      await db.zoomMeetingRegistration.upsert({
        where: {
          meetingId_userId: { meetingId: params.meetingId, userId: user.id },
        },
        create: {
          meetingId: params.meetingId,
          userId: user.id,
          participantRole: user.participantRole,
          zoomRegistrantId: res.registrant_id ?? res.id ?? null,
          zoomJoinUrl: res.join_url,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "approved",
          lastError: null,
          registeredAt: new Date(),
        },
        update: {
          participantRole: user.participantRole,
          zoomRegistrantId: res.registrant_id ?? res.id ?? null,
          zoomJoinUrl: res.join_url,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "approved",
          lastError: null,
          registeredAt: new Date(),
        },
      });
    } catch (err) {
      failed += 1;
      await db.zoomMeetingRegistration.upsert({
        where: {
          meetingId_userId: { meetingId: params.meetingId, userId: user.id },
        },
        create: {
          meetingId: params.meetingId,
          userId: user.id,
          participantRole: user.participantRole,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "failed",
          lastError: err instanceof Error ? err.message : String(err),
        },
        update: {
          participantRole: user.participantRole,
          zoomRegisteredName: registrantName.full_name,
          registrationStatus: "failed",
          lastError: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  return { approved, failed };
}

/* -------------------------------------------------------------------------- */
/* Meetings CRUD & Actions                                                    */
/* -------------------------------------------------------------------------- */

export interface CreateZoomMeetingInput {
  title: string;
  description?: string;
  startTime: string;
  duration: number;
  timezone?: string;
  autoRecording?: "cloud" | "none";
  studentIds?: string[];
  mentorIds?: string[];
  groupIds?: string[];
  useAlternativeHostForMentors?: boolean;
}

export async function createZoomMeeting(
  db: Db,
  instructor: { id: string; role: string },
  input: CreateZoomMeetingInput,
  deps: ZoomServiceDeps = {},
) {
  if (!isStaffRole(instructor.role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only instructors can create Zoom meetings",
    });
  }

  const config = deps.config ?? getZoomConfig();
  const fetchFn: FetchLike = deps.fetchFn ?? fetch;
  const getToken = getTokenGetter(db, deps);

  const timezone = input.timezone?.trim() || "Asia/Kolkata";
  const startUtc = toUtcFromTimezone(input.startTime, timezone);
  const { studentIds, mentorIds } = await expandParticipantIds(db, {
    studentIds: input.studentIds ?? [],
    mentorIds: input.mentorIds ?? [],
    groupIds: input.groupIds ?? [],
  });

  const allUserIds = [...studentIds, ...mentorIds];
  const users =
    allUserIds.length > 0
      ? await db.user.findMany({
          where: { id: { in: allUserIds } },
          select: { id: true, name: true, username: true, email: true },
        })
      : [];

  const mentorIdSet = new Set(mentorIds);
  const assignedUsers = users.map((u) => ({
    ...u,
    participantRole: (mentorIdSet.has(u.id) ? "mentor" : "student") as
      | "student"
      | "mentor",
  }));

  const shouldUseAltHost =
    config.enableAltHostForMentors && Boolean(input.useAlternativeHostForMentors);
  const altHostEmails = shouldUseAltHost
    ? assignedUsers
        .filter((u) => u.participantRole === "mentor" && u.email)
        .map((u) => u.email!)
    : [];

  try {
    const accessToken = await getToken(instructor.id);
    const created = await createZoomMeetingApi(
      accessToken,
      {
        topic: input.title,
        agenda: input.description,
        startTimeIso: toZoomStartTimeIso(startUtc),
        duration: input.duration,
        timezone,
        autoRecording: input.autoRecording ?? "cloud",
        alternativeHosts: altHostEmails,
      },
      fetchFn,
    );

    const zoomMeetingId = String(created.meeting.id);

    const meeting = await db.zoomMeeting.create({
      data: {
        title: input.title,
        description: input.description ?? null,
        instructorId: instructor.id,
        zoomMeetingId,
        zoomMeetingUuid: created.meeting.uuid ?? null,
        zoomJoinUrl: created.meeting.join_url ?? null,
        password: created.meeting.password ?? null,
        registrationEnabled: true,
        autoRecording: created.autoRecordingApplied,
        startTime: startUtc,
        duration: input.duration,
        timezone,
        studentIds,
        mentorIds,
        groupIds: input.groupIds ?? [],
        useAlternativeHostForMentors: shouldUseAltHost,
        status: "scheduled",
        attendanceSyncStatus: "pending",
        recordingSyncStatus:
          created.autoRecordingApplied === "cloud" ? "pending" : "none",
      },
    });

    const regStats = await registerUsersForMeeting(
      db,
      {
        meetingId: meeting.id,
        zoomMeetingId,
        accessToken,
        users: assignedUsers,
      },
      deps,
    );

    return {
      meeting: {
        id: meeting.id,
        title: meeting.title,
        description: meeting.description,
        instructorId: meeting.instructorId,
        zoomMeetingId: meeting.zoomMeetingId,
        zoomMeetingUuid: meeting.zoomMeetingUuid,
        autoRecording: meeting.autoRecording,
        startTime: meeting.startTime,
        duration: meeting.duration,
        timezone: meeting.timezone,
        studentIds: meeting.studentIds,
        mentorIds: meeting.mentorIds,
        groupIds: meeting.groupIds,
        status: meeting.status,
        attendanceSyncStatus: meeting.attendanceSyncStatus,
        recordingSyncStatus: meeting.recordingSyncStatus,
      },
      registrationSummary: regStats,
      warnings: created.warnings,
    };
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

export async function listInstructorZoomMeetings(db: Db, instructorId: string) {
  const meetings = await db.zoomMeeting.findMany({
    where: { instructorId },
    orderBy: { startTime: "desc" },
    include: {
      registrations: {
        select: {
          id: true,
          userId: true,
          participantRole: true,
          zoomRegisteredName: true,
          registrationStatus: true,
          lastError: true,
          user: { select: { name: true, username: true, email: true } },
        },
      },
      _count: {
        select: { recordings: true, attendances: true },
      },
    },
  });

  return meetings.map((m) => {
    const approvedCount = m.registrations.filter(
      (r) => r.registrationStatus === "approved",
    ).length;
    const failedCount = m.registrations.filter(
      (r) => r.registrationStatus === "failed",
    ).length;

    return {
      id: m.id,
      title: m.title,
      description: m.description,
      zoomMeetingId: m.zoomMeetingId,
      autoRecording: m.autoRecording,
      startTime: m.startTime,
      actualStartTime: m.actualStartTime,
      actualEndTime: m.actualEndTime,
      duration: m.duration,
      actualDurationMinutes: m.actualDurationMinutes,
      timezone: m.timezone,
      studentIds: m.studentIds,
      mentorIds: m.mentorIds,
      groupIds: m.groupIds,
      status: m.status,
      attendanceSyncStatus: m.attendanceSyncStatus,
      attendanceSyncedAt: m.attendanceSyncedAt,
      recordingSyncStatus: m.recordingSyncStatus,
      approvedCount,
      failedCount,
      recordingCount: m._count.recordings,
      attendanceCount: m._count.attendances,
      mentors: m.registrations
        .filter((r) => r.participantRole === "mentor")
        .map((r) => ({
          userId: r.userId,
          zoomRegisteredName: r.zoomRegisteredName,
          registrationStatus: r.registrationStatus,
        })),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  });
}

async function listParticipantZoomMeetings(
  db: Db,
  userId: string,
  participantRole: "student" | "mentor",
) {
  const meetings = await db.zoomMeeting.findMany({
    where:
      participantRole === "mentor"
        ? { mentorIds: { has: userId } }
        : { studentIds: { has: userId } },
    orderBy: { startTime: "desc" },
    include: {
      instructor: { select: { name: true, username: true } },
      registrations: {
        where: { userId },
        select: {
          registrationStatus: true,
          zoomRegisteredName: true,
        },
      },
      attendances: {
        where: { userId },
        select: {
          totalDurationMinutes: true,
          attendancePercent: true,
          status: true,
          sessionCount: true,
        },
      },
      _count: {
        select: { recordings: true },
      },
    },
  });

  // Strict security: never expose password, start_url, tokens, or other users' joinUrl
  return meetings.map((m) => {
    const myReg = m.registrations[0] ?? null;
    const myAttendance = m.attendances[0] ?? null;
    return {
      id: m.id,
      title: m.title,
      description: m.description,
      zoomMeetingId: m.zoomMeetingId,
      startTime: m.startTime,
      duration: m.duration,
      timezone: m.timezone,
      status: m.status,
      participantRole,
      instructorName: m.instructor.name || m.instructor.username,
      registrationStatus: myReg?.registrationStatus ?? "pending",
      zoomRegisteredName: myReg?.zoomRegisteredName ?? null,
      myAttendance,
      recordingCount: m._count.recordings,
      coHostHint:
        participantRole === "mentor"
          ? "Co-host (promoted by instructor inside Zoom)"
          : null,
    };
  });
}

export function listStudentZoomMeetings(db: Db, userId: string) {
  return listParticipantZoomMeetings(db, userId, "student");
}

export function listMentorZoomMeetings(db: Db, userId: string) {
  return listParticipantZoomMeetings(db, userId, "mentor");
}

export async function getZoomMeetingDetail(
  db: Db,
  meetingId: string,
  actor: { id: string; role: string },
) {
  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
    include: {
      instructor: { select: { id: true, name: true, username: true } },
      registrations: {
        select: {
          id: true,
          userId: true,
          participantRole: true,
          zoomRegisteredName: true,
          registrationStatus: true,
          lastError: true,
          registeredAt: true,
          user: { select: { id: true, name: true, username: true, email: true } },
        },
      },
      _count: { select: { recordings: true, attendances: true } },
    },
  });

  if (!meeting) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }

  const isOwner = meeting.instructorId === actor.id;
  const isAssignedStudent = meeting.studentIds.includes(actor.id);
  const isAssignedMentor = meeting.mentorIds.includes(actor.id);

  if (!isOwner && !isAssignedStudent && !isAssignedMentor) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have access to this meeting",
    });
  }

  if (isOwner) {
    return {
      id: meeting.id,
      title: meeting.title,
      description: meeting.description,
      zoomMeetingId: meeting.zoomMeetingId,
      autoRecording: meeting.autoRecording,
      startTime: meeting.startTime,
      actualStartTime: meeting.actualStartTime,
      actualEndTime: meeting.actualEndTime,
      duration: meeting.duration,
      actualDurationMinutes: meeting.actualDurationMinutes,
      timezone: meeting.timezone,
      studentIds: meeting.studentIds,
      mentorIds: meeting.mentorIds,
      groupIds: meeting.groupIds,
      status: meeting.status,
      attendanceSyncStatus: meeting.attendanceSyncStatus,
      attendanceSyncedAt: meeting.attendanceSyncedAt,
      recordingSyncStatus: meeting.recordingSyncStatus,
      instructorName: meeting.instructor.name || meeting.instructor.username,
      isOwner: true,
      participants: meeting.registrations.map((r) => ({
        id: r.id,
        userId: r.userId,
        name: r.user.name,
        username: r.user.username,
        email: r.user.email,
        participantRole: r.participantRole,
        zoomRegisteredName: r.zoomRegisteredName,
        registrationStatus: r.registrationStatus,
        lastError: r.lastError,
        registeredAt: r.registeredAt,
      })),
      recordingCount: meeting._count.recordings,
      attendanceCount: meeting._count.attendances,
    };
  }

  const myReg = meeting.registrations.find((r) => r.userId === actor.id);
  return {
    id: meeting.id,
    title: meeting.title,
    description: meeting.description,
    zoomMeetingId: meeting.zoomMeetingId,
    startTime: meeting.startTime,
    duration: meeting.duration,
    timezone: meeting.timezone,
    status: meeting.status,
    instructorName: meeting.instructor.name || meeting.instructor.username,
    isOwner: false,
    participantRole: isAssignedMentor ? ("mentor" as const) : ("student" as const),
    registrationStatus: myReg?.registrationStatus ?? "pending",
    zoomRegisteredName: myReg?.zoomRegisteredName ?? null,
    recordingCount: meeting._count.recordings,
  };
}

async function requireMeetingOwner(
  db: Db,
  meetingId: string,
  actorId: string,
) {
  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
  });
  if (!meeting) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }
  if (meeting.instructorId !== actorId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting host instructor can perform this action",
    });
  }
  return meeting;
}

export interface UpdateZoomMeetingInput {
  id: string;
  title?: string;
  description?: string;
  startTime?: string;
  duration?: number;
  timezone?: string;
  autoRecording?: "cloud" | "none";
  studentIds?: string[];
  mentorIds?: string[];
  groupIds?: string[];
}

export async function updateZoomMeeting(
  db: Db,
  actor: { id: string },
  input: UpdateZoomMeetingInput,
  deps: ZoomServiceDeps = {},
) {
  const meeting = await requireMeetingOwner(db, input.id, actor.id);
  const fetchFn: FetchLike = deps.fetchFn ?? fetch;
  const getToken = getTokenGetter(db, deps);

  const timezone = input.timezone?.trim() || meeting.timezone;
  const startUtc = input.startTime
    ? toUtcFromTimezone(input.startTime, timezone)
    : meeting.startTime;

  const hasParticipantChanges =
    input.studentIds !== undefined ||
    input.mentorIds !== undefined ||
    input.groupIds !== undefined;

  const { studentIds, mentorIds } = hasParticipantChanges
    ? await expandParticipantIds(db, {
        studentIds: input.studentIds ?? meeting.studentIds,
        mentorIds: input.mentorIds ?? meeting.mentorIds,
        groupIds: input.groupIds ?? meeting.groupIds,
      })
    : { studentIds: meeting.studentIds, mentorIds: meeting.mentorIds };

  try {
    const accessToken = await getToken(actor.id);

    await updateZoomMeetingApi(
      accessToken,
      meeting.zoomMeetingId,
      {
        ...(input.title ? { topic: input.title } : {}),
        ...(input.description !== undefined ? { agenda: input.description } : {}),
        ...(input.startTime ? { start_time: toZoomStartTimeIso(startUtc) } : {}),
        ...(input.duration !== undefined ? { duration: input.duration } : {}),
        timezone,
        ...(input.autoRecording
          ? { settings: { auto_recording: input.autoRecording } }
          : {}),
      },
      fetchFn,
    );

    const updated = await db.zoomMeeting.update({
      where: { id: meeting.id },
      data: {
        title: input.title ?? meeting.title,
        description:
          input.description !== undefined
            ? input.description
            : meeting.description,
        startTime: startUtc,
        duration: input.duration ?? meeting.duration,
        timezone,
        autoRecording: input.autoRecording ?? meeting.autoRecording,
        studentIds,
        mentorIds,
        groupIds: input.groupIds ?? meeting.groupIds,
      },
    });

    if (hasParticipantChanges) {
      const existingRegs = await db.zoomMeetingRegistration.findMany({
        where: { meetingId: meeting.id },
      });
      const nextAssignedIds = new Set([...studentIds, ...mentorIds]);
      const mentorSet = new Set(mentorIds);

      // Remove participants no longer assigned
      for (const reg of existingRegs) {
        if (!nextAssignedIds.has(reg.userId) && reg.registrationStatus !== "removed") {
          if (reg.zoomRegistrantId) {
            await deleteZoomRegistrantApi(
              accessToken,
              meeting.zoomMeetingId,
              reg.zoomRegistrantId,
              fetchFn,
            ).catch(() => undefined);
          }
          await db.zoomMeetingRegistration.update({
            where: { id: reg.id },
            data: { registrationStatus: "removed" },
          });
        }
      }

      // Register newly added participants or role changes
      const existingByUser = new Map(existingRegs.map((r) => [r.userId, r]));
      const toRegisterIds = [...nextAssignedIds].filter((uid) => {
        const prev = existingByUser.get(uid);
        const targetRole = mentorSet.has(uid) ? "mentor" : "student";
        return (
          !prev ||
          prev.registrationStatus === "removed" ||
          prev.registrationStatus === "failed" ||
          prev.participantRole !== targetRole
        );
      });

      if (toRegisterIds.length > 0) {
        const users = await db.user.findMany({
          where: { id: { in: toRegisterIds } },
          select: { id: true, name: true, username: true, email: true },
        });
        await registerUsersForMeeting(
          db,
          {
            meetingId: meeting.id,
            zoomMeetingId: meeting.zoomMeetingId,
            accessToken,
            users: users.map((u) => ({
              ...u,
              participantRole: mentorSet.has(u.id) ? "mentor" : "student",
            })),
          },
          deps,
        );
      }
    }

    return {
      id: updated.id,
      title: updated.title,
      description: updated.description,
      zoomMeetingId: updated.zoomMeetingId,
      autoRecording: updated.autoRecording,
      startTime: updated.startTime,
      duration: updated.duration,
      timezone: updated.timezone,
      status: updated.status,
    };
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

export async function cancelZoomMeeting(
  db: Db,
  actor: { id: string },
  meetingId: string,
  deps: ZoomServiceDeps = {},
) {
  const meeting = await requireMeetingOwner(db, meetingId, actor.id);
  const fetchFn: FetchLike = deps.fetchFn ?? fetch;
  const getToken = getTokenGetter(db, deps);

  try {
    const accessToken = await getToken(actor.id);
    await deleteZoomMeetingApi(accessToken, meeting.zoomMeetingId, fetchFn);
  } catch (err) {
    // Still allow cancelling locally if Zoom meeting was already removed
    logger.warn(
      { meetingId, err: err instanceof Error ? err.message : String(err) },
      "Failed deleting meeting in Zoom during cancel; marking cancelled locally",
    );
  }

  await db.zoomMeeting.update({
    where: { id: meeting.id },
    data: { status: "cancelled" },
  });

  return { id: meeting.id, status: "cancelled" as const };
}

/**
 * Always fetches a FRESH `start_url` from `GET /v2/meetings/{zoomMeetingId}`.
 * Only the host instructor can call this.
 */
export async function startZoomMeeting(
  db: Db,
  actor: { id: string },
  meetingId: string,
  deps: ZoomServiceDeps = {},
): Promise<{ startUrl: string; zoomMeetingId: string }> {
  const meeting = await requireMeetingOwner(db, meetingId, actor.id);
  if (meeting.status === "cancelled") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cannot start a cancelled meeting",
    });
  }

  const fetchFn: FetchLike = deps.fetchFn ?? fetch;
  const getToken = getTokenGetter(db, deps);

  try {
    const accessToken = await getToken(actor.id);
    const fresh = await getZoomMeetingApi(
      accessToken,
      meeting.zoomMeetingId,
      fetchFn,
    );
    if (!fresh.start_url) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Zoom did not return a fresh start URL",
      });
    }
    return {
      startUrl: fresh.start_url,
      zoomMeetingId: meeting.zoomMeetingId,
    };
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

export async function retryFailedZoomRegistrations(
  db: Db,
  actor: { id: string },
  meetingId: string,
  deps: ZoomServiceDeps = {},
) {
  const meeting = await requireMeetingOwner(db, meetingId, actor.id);
  if (meeting.status === "cancelled") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cannot retry registrations on a cancelled meeting",
    });
  }

  const failedRegs = await db.zoomMeetingRegistration.findMany({
    where: {
      meetingId: meeting.id,
      registrationStatus: "failed",
    },
    include: {
      user: { select: { id: true, name: true, username: true, email: true } },
    },
  });

  if (failedRegs.length === 0) {
    return { approved: 0, failed: 0 };
  }

  try {
    const accessToken = await getTokenGetter(db, deps)(actor.id);
    return await registerUsersForMeeting(
      db,
      {
        meetingId: meeting.id,
        zoomMeetingId: meeting.zoomMeetingId,
        accessToken,
        users: failedRegs.map((r) => ({
          ...r.user,
          participantRole: r.participantRole,
        })),
      },
      deps,
    );
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

/**
 * Returns ONLY the caller's own unique Zoom registrant `join_url`.
 * Does NOT append `?uname=` to `join_url`. Rejects cancelled meetings and
 * unassigned users with `FORBIDDEN`.
 */
export async function joinZoomMeeting(
  db: Db,
  actor: { id: string },
  meetingId: string,
): Promise<{ joinUrl: string; participantRole: "student" | "mentor" }> {
  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
    select: {
      id: true,
      status: true,
      studentIds: true,
      mentorIds: true,
      registrations: {
        where: { userId: actor.id },
        select: {
          participantRole: true,
          zoomJoinUrl: true,
          registrationStatus: true,
        },
      },
    },
  });

  if (!meeting) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }

  const isAssignedStudent = meeting.studentIds.includes(actor.id);
  const isAssignedMentor = meeting.mentorIds.includes(actor.id);
  if (!isAssignedStudent && !isAssignedMentor) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You are not assigned to this meeting",
    });
  }

  if (meeting.status === "cancelled") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This meeting has been cancelled",
    });
  }

  const reg = meeting.registrations[0];
  if (!reg || reg.registrationStatus !== "approved" || !reg.zoomJoinUrl) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Your Zoom registration is not approved yet. Please contact your instructor.",
    });
  }

  return {
    joinUrl: reg.zoomJoinUrl,
    participantRole: reg.participantRole,
  };
}

/* -------------------------------------------------------------------------- */
/* Attendance                                                                 */
/* -------------------------------------------------------------------------- */

export async function triggerMeetingAttendanceSync(
  db: Db,
  actor: { id: string },
  meetingId: string,
  deps: ZoomServiceDeps = {},
) {
  await requireMeetingOwner(db, meetingId, actor.id);
  try {
    return await syncMeetingAttendance(db, meetingId, deps);
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

export async function getMeetingAttendanceReport(
  db: Db,
  actor: { id: string },
  meetingId: string,
) {
  const meeting = await requireMeetingOwner(db, meetingId, actor.id);
  const rows = await db.zoomMeetingAttendance.findMany({
    where: { meetingId: meeting.id },
    orderBy: [{ status: "asc" }, { totalDurationMinutes: "desc" }],
    include: {
      user: { select: { id: true, name: true, username: true, email: true } },
    },
  });

  const participants = rows
    .filter((r) => r.userId !== null)
    .map((r) => ({
      id: r.id,
      userId: r.userId!,
      name: r.user?.name ?? r.rawZoomUserName ?? "Unknown",
      username: r.user?.username ?? "",
      email: r.user?.email ?? r.rawZoomEmail ?? null,
      participantRole: r.participantRole,
      source: r.source,
      totalDurationMinutes: r.totalDurationMinutes,
      totalDurationSeconds: r.totalDurationSeconds,
      meetingDurationMinutes: r.meetingDurationMinutes,
      attendancePercent: r.attendancePercent,
      status: r.status,
      firstJoinedAt: r.firstJoinedAt,
      lastLeftAt: r.lastLeftAt,
      sessionCount: r.sessionCount,
      sessions: r.sessions,
      matchedBy: r.matchedBy,
      syncedAt: r.syncedAt,
    }));

  const unmatchedGuests = rows
    .filter((r) => r.userId === null)
    .map((r) => ({
      id: r.id,
      rawZoomUserName: r.rawZoomUserName ?? "Unknown Guest",
      rawZoomEmail: r.rawZoomEmail ?? null,
      totalDurationMinutes: r.totalDurationMinutes,
      totalDurationSeconds: r.totalDurationSeconds,
      sessionCount: r.sessionCount,
      sessions: r.sessions,
      firstJoinedAt: r.firstJoinedAt,
      lastLeftAt: r.lastLeftAt,
    }));

  return {
    meeting: {
      id: meeting.id,
      title: meeting.title,
      duration: meeting.duration,
      actualDurationMinutes: meeting.actualDurationMinutes,
      attendanceSyncStatus: meeting.attendanceSyncStatus,
      attendanceSyncedAt: meeting.attendanceSyncedAt,
    },
    participants,
    unmatchedGuests,
  };
}

export async function getMyZoomAttendance(db: Db, userId: string) {
  const rows = await db.zoomMeetingAttendance.findMany({
    where: { userId },
    orderBy: { syncedAt: "desc" },
    include: {
      meeting: {
        select: {
          id: true,
          title: true,
          startTime: true,
          duration: true,
          actualDurationMinutes: true,
          timezone: true,
          status: true,
        },
      },
    },
  });

  return rows.map((r) => ({
    id: r.id,
    meetingId: r.meetingId,
    meetingTitle: r.meeting.title,
    meetingStartTime: r.meeting.startTime,
    meetingTimezone: r.meeting.timezone,
    participantRole: r.participantRole,
    totalDurationMinutes: r.totalDurationMinutes,
    totalDurationSeconds: r.totalDurationSeconds,
    meetingDurationMinutes: r.meetingDurationMinutes,
    attendancePercent: r.attendancePercent,
    status: r.status,
    firstJoinedAt: r.firstJoinedAt,
    lastLeftAt: r.lastLeftAt,
    sessionCount: r.sessionCount,
    sessions: r.sessions,
    syncedAt: r.syncedAt,
  }));
}

/* -------------------------------------------------------------------------- */
/* Recordings                                                                 */
/* -------------------------------------------------------------------------- */

export async function triggerMeetingRecordingsSync(
  db: Db,
  actor: { id: string },
  meetingId: string,
  deps: ZoomServiceDeps = {},
) {
  await requireMeetingOwner(db, meetingId, actor.id);
  try {
    return await syncMeetingRecordings(db, meetingId, deps);
  } catch (err) {
    throw mapZoomErrorToTRPC(err);
  }
}

export async function getMeetingRecordingsList(
  db: Db,
  actor: { id: string },
  meetingId: string,
) {
  const meeting = await db.zoomMeeting.findUnique({
    where: { id: meetingId },
    select: {
      id: true,
      instructorId: true,
      studentIds: true,
      mentorIds: true,
    },
  });
  if (!meeting) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }

  const allowed =
    meeting.instructorId === actor.id ||
    meeting.studentIds.includes(actor.id) ||
    meeting.mentorIds.includes(actor.id);

  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have access to this meeting's recordings",
    });
  }

  const recordings = await db.zoomMeetingRecording.findMany({
    where: { meetingId: meeting.id },
    orderBy: { createdAt: "desc" },
  });

  return recordings.map(sanitizeRecordingForClient);
}

export async function getMyZoomRecordings(db: Db, userId: string) {
  const recordings = await db.zoomMeetingRecording.findMany({
    where: {
      meeting: {
        OR: [
          { instructorId: userId },
          { studentIds: { has: userId } },
          { mentorIds: { has: userId } },
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    include: {
      meeting: {
        select: { id: true, title: true, startTime: true, timezone: true },
      },
    },
  });

  return recordings.map((r) => ({
    ...sanitizeRecordingForClient(r),
    meetingTitle: r.meeting.title,
    meetingStartTime: r.meeting.startTime,
    meetingTimezone: r.meeting.timezone,
  }));
}

export async function deleteZoomRecording(
  db: Db,
  actor: { id: string },
  recordingId: string,
) {
  const recording = await db.zoomMeetingRecording.findUnique({
    where: { id: recordingId },
  });
  if (!recording) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Recording not found" });
  }
  if (recording.instructorId !== actor.id) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the recording owner can delete this recording",
    });
  }

  if (recording.storageMode === "stored_file" && recording.storageKey) {
    await deleteStoredRecordingObject(recording.storageKey).catch((err) => {
      logger.warn(
        { recordingId, err: err instanceof Error ? err.message : String(err) },
        "Failed deleting mirrored S3 object",
      );
    });
  }

  await db.zoomMeetingRecording.delete({ where: { id: recordingId } });
  return { id: recordingId };
}

export async function resolveRecordingStreamTarget(
  db: Db,
  actor: { id: string },
  recordingId: string,
  deps: ZoomServiceDeps = {},
): Promise<
  | { mode: "redirect"; url: string; contentType: string | null }
  | {
      mode: "proxy";
      url: string;
      headers: Record<string, string>;
      contentType: string;
    }
> {
  const recording = await db.zoomMeetingRecording.findUnique({
    where: { id: recordingId },
    include: {
      meeting: {
        select: {
          instructorId: true,
          studentIds: true,
          mentorIds: true,
        },
      },
    },
  });

  if (!recording) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Recording not found" });
  }

  const allowed =
    recording.meeting.instructorId === actor.id ||
    recording.meeting.studentIds.includes(actor.id) ||
    recording.meeting.mentorIds.includes(actor.id);

  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have access to this recording",
    });
  }

  if (recording.storageMode === "stored_file" && recording.storageKey) {
    const signedUrl = await getRecordingSignedUrl(recording.storageKey, 3600);
    return { mode: "redirect", url: signedUrl, contentType: null };
  }

  // In zoom_url mode, proxy downloadUrl server-side with instructor Bearer token
  // so clients never see raw Zoom OAuth tokens or download_token params.
  if (recording.downloadUrl) {
    const accessToken = await getTokenGetter(db, deps)(recording.instructorId);
    return {
      mode: "proxy",
      url: recording.downloadUrl,
      headers: { Authorization: `Bearer ${accessToken}` },
      contentType:
        recording.fileType.toUpperCase() === "MP4"
          ? "video/mp4"
          : "application/octet-stream",
    };
  }

  if (recording.playUrl) {
    return { mode: "redirect", url: recording.playUrl, contentType: null };
  }

  throw new TRPCError({
    code: "NOT_FOUND",
    message: "Recording media URL is unavailable",
  });
}

/* -------------------------------------------------------------------------- */
/* Webhooks                                                                   */
/* -------------------------------------------------------------------------- */

export interface ZoomWebhookBody {
  event?: string;
  event_ts?: number;
  download_token?: string;
  payload?: {
    plainToken?: string;
    object?: {
      id?: string | number;
      uuid?: string;
      start_time?: string;
      end_time?: string;
      duration?: number;
      recording_files?: ZoomRecordingFile[];
    };
  };
}

export async function handleZoomWebhook(
  db: Db,
  params: {
    rawBody: string;
    timestampHeader: string | null | undefined;
    signatureHeader: string | null | undefined;
  },
  deps: ZoomServiceDeps = {},
): Promise<
  | { status: 401; body: { error: string } }
  | { status: 400; body: { error: string } }
  | { status: 200; body: Record<string, unknown> }
> {
  const config = deps.config ?? getZoomConfig();
  const verification = verifyZoomWebhookSignature({
    rawBody: params.rawBody,
    timestampHeader: params.timestampHeader,
    signatureHeader: params.signatureHeader,
    webhookSecretToken: config.webhookSecretToken,
    nowMs: deps.now ? deps.now().getTime() : Date.now(),
  });

  if (!verification.valid) {
    return {
      status: 401,
      body: { error: verification.reason ?? "Invalid webhook signature" },
    };
  }

  let parsed: ZoomWebhookBody;
  try {
    parsed = JSON.parse(params.rawBody) as ZoomWebhookBody;
  } catch {
    return { status: 400, body: { error: "Invalid JSON payload" } };
  }

  const eventType = parsed.event ?? "";

  // Zoom URL validation CRC challenge
  if (eventType === "endpoint.url_validation") {
    const plainToken = parsed.payload?.plainToken;
    if (!plainToken) {
      return { status: 400, body: { error: "Missing plainToken" } };
    }
    const encryptedToken = computeZoomValidationToken(
      plainToken,
      config.webhookSecretToken,
    );
    return {
      status: 200,
      body: { plainToken, encryptedToken },
    };
  }

  const obj = parsed.payload?.object;
  const zoomMeetingId = obj?.id !== undefined ? String(obj.id) : "";
  const zoomMeetingUuid = obj?.uuid ?? "";
  const eventTs = parsed.event_ts ?? 0;
  const eventKey = `${eventType}:${zoomMeetingUuid || zoomMeetingId}:${eventTs}`;

  // Idempotency check
  const existing = await db.zoomWebhookEvent.findUnique({
    where: { eventKey },
    select: { id: true },
  });
  if (existing) {
    return { status: 200, body: { ok: true, duplicate: true } };
  }

  await db.zoomWebhookEvent.create({
    data: {
      eventKey,
      eventType,
      status: "processed",
      processedAt: new Date(),
    },
  });

  const runBackground = deps.runBackground ?? defaultRunBackground;

  if (eventType === "meeting.ended" && (zoomMeetingUuid || zoomMeetingId)) {
    const meeting = await db.zoomMeeting.findFirst({
      where: {
        OR: [
          ...(zoomMeetingUuid ? [{ zoomMeetingUuid }] : []),
          ...(zoomMeetingId ? [{ zoomMeetingId }] : []),
        ],
      },
      select: { id: true },
    });

    if (meeting) {
      await db.zoomMeeting.update({
        where: { id: meeting.id },
        data: {
          status: "ended",
          zoomMeetingUuid: zoomMeetingUuid || undefined,
          actualStartTime: obj?.start_time ? new Date(obj.start_time) : undefined,
          actualEndTime: obj?.end_time ? new Date(obj.end_time) : undefined,
          actualDurationMinutes:
            typeof obj?.duration === "number" ? obj.duration : undefined,
        },
      });

      runBackground(async () => {
        await syncMeetingAttendance(db, meeting.id, deps);
      });
    }
  }

  if (
    eventType === "recording.completed" &&
    (zoomMeetingUuid || zoomMeetingId)
  ) {
    const meeting = await db.zoomMeeting.findFirst({
      where: {
        OR: [
          ...(zoomMeetingUuid ? [{ zoomMeetingUuid }] : []),
          ...(zoomMeetingId ? [{ zoomMeetingId }] : []),
        ],
      },
      select: { id: true },
    });

    if (meeting) {
      const files = Array.isArray(obj?.recording_files)
        ? obj.recording_files
        : [];
      runBackground(async () => {
        await syncMeetingRecordingFiles(
          db,
          {
            meetingId: meeting.id,
            zoomMeetingUuid: zoomMeetingUuid || null,
            recordingFiles: files,
            webhookDownloadToken: parsed.download_token ?? null,
          },
          deps,
        );
      });
    }
  }

  return { status: 200, body: { ok: true } };
}
