import { z } from "zod";

import {
  cancelZoomMeeting,
  createZoomMeeting,
  createZoomOAuthConnectUrl,
  deleteZoomRecording,
  disconnectZoomConnection,
  getMeetingAttendanceReport,
  getMeetingRecordingsList,
  getMyZoomAttendance,
  getMyZoomRecordings,
  getZoomConnectionStatus,
  getZoomMeetingDetail,
  joinZoomMeeting,
  listInstructorZoomMeetings,
  listMentorZoomMeetings,
  listStudentZoomMeetings,
  retryFailedZoomRegistrations,
  startZoomMeeting,
  triggerMeetingAttendanceSync,
  triggerMeetingRecordingsSync,
  updateZoomMeeting,
} from "../lib/zoom";
import { createTRPCRouter, protectedProcedure, staffProcedure } from "../trpc";

const meetingIdSchema = z.object({ id: z.string().min(1) });

export const zoomRouter = createTRPCRouter({
  /* OAuth Connection */
  getConnectionStatus: staffProcedure.query(({ ctx }) =>
    getZoomConnectionStatus(ctx.db, ctx.session.user.id),
  ),

  getConnectUrl: staffProcedure.mutation(({ ctx }) =>
    createZoomOAuthConnectUrl(ctx.db, {
      id: ctx.session.user.id,
      role: ctx.session.user.role,
    }),
  ),

  disconnect: staffProcedure.mutation(({ ctx }) =>
    disconnectZoomConnection(ctx.db, ctx.session.user.id),
  ),

  /* Assignable Users & Groups for Create/Edit Meeting */
  listAssignableOptions: staffProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId;
    const userWhere = orgId
      ? { organizationId: orgId, disabledAt: null }
      : { disabledAt: null };

    const [students, mentors, courses, groups] = await Promise.all([
      ctx.db.user.findMany({
        where: { ...userWhere, role: "STUDENT" },
        select: { id: true, name: true, username: true, email: true },
        orderBy: { name: "asc" },
        take: 500,
      }),
      ctx.db.user.findMany({
        where: { ...userWhere, role: "MENTOR" },
        select: { id: true, name: true, username: true, email: true },
        orderBy: { name: "asc" },
        take: 200,
      }),
      ctx.db.course.findMany({
        where: orgId
          ? { createdBy: { organizationId: orgId } }
          : undefined,
        select: { id: true, title: true },
        orderBy: { title: "asc" },
        take: 100,
      }),
      ctx.db.chatGroup.findMany({
        where: {
          archivedAt: null,
          ...(orgId ? { organizationId: orgId } : {}),
        },
        select: { id: true, name: true, type: true },
        orderBy: { name: "asc" },
        take: 100,
      }),
    ]);

    return {
      students,
      mentors,
      groups: [
        ...courses.map((c) => ({ id: c.id, name: c.title, kind: "course" as const })),
        ...groups.map((g) => ({ id: g.id, name: g.name, kind: "group" as const })),
      ],
    };
  }),

  /* Meetings CRUD */
  createMeeting: staffProcedure
    .input(
      z.object({
        title: z.string().trim().min(1).max(200),
        description: z.string().max(2000).optional(),
        startTime: z.string().min(1),
        duration: z.number().int().min(5).max(1440),
        timezone: z.string().min(1).default("Asia/Kolkata"),
        autoRecording: z.enum(["cloud", "none"]).default("cloud"),
        studentIds: z.array(z.string()).default([]),
        mentorIds: z.array(z.string()).default([]),
        groupIds: z.array(z.string()).default([]),
        useAlternativeHostForMentors: z.boolean().default(false),
      }),
    )
    .mutation(({ ctx, input }) =>
      createZoomMeeting(
        ctx.db,
        { id: ctx.session.user.id, role: ctx.session.user.role },
        input,
      ),
    ),

  listInstructorMeetings: staffProcedure.query(({ ctx }) =>
    listInstructorZoomMeetings(ctx.db, ctx.session.user.id),
  ),

  listStudentMeetings: protectedProcedure.query(({ ctx }) =>
    listStudentZoomMeetings(ctx.db, ctx.session.user.id),
  ),

  listMentorMeetings: protectedProcedure.query(({ ctx }) =>
    listMentorZoomMeetings(ctx.db, ctx.session.user.id),
  ),

  getMeeting: protectedProcedure
    .input(meetingIdSchema)
    .query(({ ctx, input }) =>
      getZoomMeetingDetail(ctx.db, input.id, {
        id: ctx.session.user.id,
        role: ctx.session.user.role,
      }),
    ),

  updateMeeting: staffProcedure
    .input(
      z.object({
        id: z.string().min(1),
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
        startTime: z.string().min(1).optional(),
        duration: z.number().int().min(5).max(1440).optional(),
        timezone: z.string().min(1).optional(),
        autoRecording: z.enum(["cloud", "none"]).optional(),
        studentIds: z.array(z.string()).optional(),
        mentorIds: z.array(z.string()).optional(),
        groupIds: z.array(z.string()).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      updateZoomMeeting(ctx.db, { id: ctx.session.user.id }, input),
    ),

  deleteMeeting: staffProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      cancelZoomMeeting(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  startMeeting: staffProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      startZoomMeeting(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  retryRegistrations: staffProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      retryFailedZoomRegistrations(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  joinMeeting: protectedProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      joinZoomMeeting(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  /* Auto Attendance */
  syncAttendance: staffProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      triggerMeetingAttendanceSync(
        ctx.db,
        { id: ctx.session.user.id },
        input.id,
      ),
    ),

  getAttendance: staffProcedure
    .input(meetingIdSchema)
    .query(({ ctx, input }) =>
      getMeetingAttendanceReport(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  getMyAttendance: protectedProcedure.query(({ ctx }) =>
    getMyZoomAttendance(ctx.db, ctx.session.user.id),
  ),

  /* Auto Cloud Recordings */
  syncRecordings: staffProcedure
    .input(meetingIdSchema)
    .mutation(({ ctx, input }) =>
      triggerMeetingRecordingsSync(
        ctx.db,
        { id: ctx.session.user.id },
        input.id,
      ),
    ),

  getRecordings: protectedProcedure
    .input(meetingIdSchema)
    .query(({ ctx, input }) =>
      getMeetingRecordingsList(ctx.db, { id: ctx.session.user.id }, input.id),
    ),

  getMyRecordings: protectedProcedure.query(({ ctx }) =>
    getMyZoomRecordings(ctx.db, ctx.session.user.id),
  ),

  deleteRecording: staffProcedure
    .input(z.object({ recordingId: z.string().min(1) }))
    .mutation(({ ctx, input }) =>
      deleteZoomRecording(ctx.db, { id: ctx.session.user.id }, input.recordingId),
    ),
});
