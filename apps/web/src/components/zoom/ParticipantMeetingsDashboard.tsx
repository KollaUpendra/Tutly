"use client";

import { useState } from "react";
import { Film, Loader2, ShieldCheck } from "lucide-react";

import { Badge } from "@tutly/ui/badge";
import { Button } from "@tutly/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tutly/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tutly/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tutly/ui/tabs";

import { api } from "@/trpc/react";

import { ZoomJoinButton } from "./ZoomJoinButton";
import { ZoomRecordingsDialog } from "./ZoomRecordingsDialog";
import { formatMeetingDateTime, formatMinutes } from "./zoom-helpers";

export function ParticipantMeetingsDashboard({
  role,
}: {
  role: "STUDENT" | "MENTOR";
}) {
  const isMentor = role === "MENTOR";
  const [recordingsMeeting, setRecordingsMeeting] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const studentMeetingsQ = api.zoom.listStudentMeetings.useQuery(undefined, {
    enabled: !isMentor,
  });
  const mentorMeetingsQ = api.zoom.listMentorMeetings.useQuery(undefined, {
    enabled: isMentor,
  });
  const attendanceQ = api.zoom.getMyAttendance.useQuery();
  const recordingsQ = api.zoom.getMyRecordings.useQuery();
  const joinMut = api.zoom.joinMeeting.useMutation();

  const meetingsQ = isMentor ? mentorMeetingsQ : studentMeetingsQ;
  const meetings = meetingsQ.data ?? [];
  const attendanceRows = attendanceQ.data ?? [];
  const recordings = recordingsQ.data ?? [];
  const activeRecording =
    recordings.find((r) => r.id === playingId) ??
    recordings.find((r) => r.fileType.toUpperCase() === "MP4") ??
    null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div>
        <h1 className="text-foreground text-xl font-semibold tracking-tight sm:text-2xl">
          My Zoom Meetings
        </h1>
        <p className="text-muted-foreground text-sm">
          {isMentor
            ? "Meetings assigned to you as a Mentor. Join via Zoom Desktop App or Browser — the instructor can promote you to co-host inside Zoom."
            : "Meetings assigned to you. Clicking Join opens Zoom where you can use either the Zoom Desktop App or Join from your browser."}
        </p>
      </div>

      <Tabs defaultValue="meetings" className="space-y-4">
        <TabsList>
          <TabsTrigger value="meetings">
            Meetings ({meetings.length})
          </TabsTrigger>
          <TabsTrigger value="attendance">
            My Attendance ({attendanceRows.length})
          </TabsTrigger>
          <TabsTrigger value="recordings">
            Recordings ({recordings.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="meetings" className="space-y-4">
          {meetingsQ.isLoading ? (
            <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading meetings...
            </div>
          ) : meetings.length === 0 ? (
            <div className="text-muted-foreground rounded-md border border-dashed py-12 text-center text-sm">
              No Zoom meetings are assigned to you yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {meetings.map((m) => (
                <Card key={m.id}>
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <CardTitle className="text-base">{m.title}</CardTitle>
                        <CardDescription>
                          Host: {m.instructorName} ·{" "}
                          {formatMeetingDateTime(m.startTime, m.timezone)} (
                          {m.duration} min)
                        </CardDescription>
                      </div>
                      <Badge
                        variant={
                          m.status === "cancelled"
                            ? "destructive"
                            : m.status === "completed"
                              ? "default"
                              : "secondary"
                        }
                        className="capitalize"
                      >
                        {m.status}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {m.description && (
                      <p className="text-muted-foreground text-sm">
                        {m.description}
                      </p>
                    )}

                    {isMentor && (
                      <div className="flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        Co-host (promoted by instructor inside Zoom)
                      </div>
                    )}

                    {!isMentor && (
                      <p className="text-muted-foreground text-xs">
                        Tip: You can join using the Zoom Desktop App or click
                        &ldquo;Join from your browser&rdquo; in the opened tab.
                      </p>
                    )}

                    {m.myAttendance && (
                      <div className="bg-muted/40 flex items-center justify-between rounded-md px-3 py-1.5 text-xs">
                        <span>
                          Your attendance:{" "}
                          <strong>
                            {formatMinutes(m.myAttendance.totalDurationMinutes)}
                          </strong>{" "}
                          ({m.myAttendance.attendancePercent}%)
                        </span>
                        <Badge
                          className={
                            m.myAttendance.status === "present"
                              ? "bg-emerald-600 text-white"
                              : m.myAttendance.status === "partial"
                                ? "bg-amber-500 text-white"
                                : ""
                          }
                          variant={
                            m.myAttendance.status === "absent"
                              ? "destructive"
                              : "default"
                          }
                        >
                          {m.myAttendance.status}
                        </Badge>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <ZoomJoinButton
                        label="Join Meeting"
                        disabled={
                          m.status === "cancelled" ||
                          m.registrationStatus !== "approved"
                        }
                        fetchUrl={async () => {
                          const res = await joinMut.mutateAsync({ id: m.id });
                          return res.joinUrl;
                        }}
                      />
                      {m.recordingCount > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setRecordingsMeeting({ id: m.id, title: m.title })
                          }
                        >
                          <Film className="mr-1.5 h-3.5 w-3.5" />
                          Recordings ({m.recordingCount})
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="attendance">
          {attendanceQ.isLoading ? (
            <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading attendance...
            </div>
          ) : attendanceRows.length === 0 ? (
            <div className="text-muted-foreground rounded-md border border-dashed py-12 text-center text-sm">
              No Zoom attendance records synced yet.
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Meeting</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Minutes Stayed</TableHead>
                    <TableHead>%</TableHead>
                    <TableHead>Sessions</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {attendanceRows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="font-medium">
                        {row.meetingTitle}
                      </TableCell>
                      <TableCell className="text-xs">
                        {formatMeetingDateTime(
                          row.meetingStartTime,
                          row.meetingTimezone,
                        )}
                      </TableCell>
                      <TableCell className="font-medium tabular-nums">
                        {formatMinutes(row.totalDurationMinutes)}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {row.attendancePercent}%
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {row.sessionCount}
                      </TableCell>
                      <TableCell>
                        <Badge
                          className={
                            row.status === "present"
                              ? "bg-emerald-600 text-white"
                              : row.status === "partial"
                                ? "bg-amber-500 text-white"
                                : ""
                          }
                          variant={
                            row.status === "absent" ? "destructive" : "default"
                          }
                        >
                          {row.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="recordings" className="space-y-4">
          {recordingsQ.isLoading ? (
            <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading recordings...
            </div>
          ) : recordings.length === 0 ? (
            <div className="text-muted-foreground rounded-md border border-dashed py-12 text-center text-sm">
              No Zoom cloud recordings available yet.
            </div>
          ) : (
            <div className="space-y-4">
              {activeRecording &&
                activeRecording.fileType.toUpperCase() === "MP4" && (
                  <div className="space-y-2 rounded-md border bg-black p-1">
                    <video
                      key={activeRecording.id}
                      src={activeRecording.streamUrl}
                      controls
                      className="aspect-video w-full rounded"
                    />
                    <div className="px-2 pb-1 text-xs text-white/80">
                      {activeRecording.meetingTitle} — {activeRecording.title}
                    </div>
                  </div>
                )}

              <div className="divide-y rounded-md border">
                {recordings.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div>
                      <p className="text-sm font-medium">{rec.title}</p>
                      <p className="text-muted-foreground text-xs">
                        {rec.meetingTitle} ·{" "}
                        {formatMeetingDateTime(
                          rec.meetingStartTime,
                          rec.meetingTimezone,
                        )}{" "}
                        · {rec.fileType}
                      </p>
                    </div>
                    {rec.fileType.toUpperCase() === "MP4" ? (
                      <Button
                        size="sm"
                        variant={
                          activeRecording?.id === rec.id ? "default" : "outline"
                        }
                        onClick={() => setPlayingId(rec.id)}
                      >
                        Play
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" asChild>
                        <a
                          href={rec.streamUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open
                        </a>
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <ZoomRecordingsDialog
        meetingId={recordingsMeeting?.id ?? null}
        meetingTitle={recordingsMeeting?.title}
        isOwner={false}
        open={Boolean(recordingsMeeting)}
        onOpenChange={(open) => !open && setRecordingsMeeting(null)}
      />
    </div>
  );
}
