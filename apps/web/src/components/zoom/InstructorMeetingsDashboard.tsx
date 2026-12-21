"use client";

import { useState } from "react";
import {
  ClipboardCheck,
  Film,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@tutly/ui/badge";
import { Button } from "@tutly/ui/button";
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

import { ZoomAttendanceDialog } from "./ZoomAttendanceDialog";
import { ZoomConnectionCard } from "./ZoomConnectionCard";
import { ZoomJoinButton } from "./ZoomJoinButton";
import {
  ZoomMeetingFormDialog,
  type EditableZoomMeeting,
} from "./ZoomMeetingFormDialog";
import { ZoomParticipantsDialog } from "./ZoomParticipantsDialog";
import { ZoomRecordingsDialog } from "./ZoomRecordingsDialog";
import { formatMeetingDateTime, type MeetingFormValues } from "./zoom-helpers";

function SyncBadge({ status }: { status: string }) {
  if (status === "synced") {
    return (
      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
        Synced
      </Badge>
    );
  }
  if (status === "syncing") {
    return <Badge variant="secondary">Syncing</Badge>;
  }
  if (status === "failed") {
    return <Badge variant="destructive">Failed</Badge>;
  }
  if (status === "none") {
    return <Badge variant="outline">None</Badge>;
  }
  return <Badge variant="secondary">Pending</Badge>;
}

export function InstructorMeetingsDashboard() {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<EditableZoomMeeting | null>(null);
  const [participantsMeetingId, setParticipantsMeetingId] = useState<
    string | null
  >(null);
  const [attendanceMeeting, setAttendanceMeeting] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [recordingsMeeting, setRecordingsMeeting] = useState<{
    id: string;
    title: string;
  } | null>(null);

  const statusQ = api.zoom.getConnectionStatus.useQuery();
  const meetingsQ = api.zoom.listInstructorMeetings.useQuery();

  const createMut = api.zoom.createMeeting.useMutation({
    onSuccess: async (res) => {
      if (res.warnings.length > 0) {
        toast.warning(res.warnings.join(" "));
      }
      toast.success(
        `Meeting created (${res.registrationSummary.approved} approved, ${res.registrationSummary.failed} failed).`,
      );
      setFormOpen(false);
      await meetingsQ.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMut = api.zoom.updateMeeting.useMutation({
    onSuccess: async () => {
      toast.success("Meeting updated");
      setFormOpen(false);
      setEditing(null);
      await meetingsQ.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  const startMut = api.zoom.startMeeting.useMutation();

  const retryMut = api.zoom.retryRegistrations.useMutation({
    onSuccess: async (res) => {
      toast.success(
        `Retried registrations: ${res.approved} approved, ${res.failed} failed.`,
      );
      await meetingsQ.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMut = api.zoom.deleteMeeting.useMutation({
    onSuccess: async () => {
      toast.success("Meeting cancelled");
      await meetingsQ.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  const handleFormSubmit = async (values: MeetingFormValues) => {
    if (editing) {
      await updateMut.mutateAsync({
        id: editing.id,
        title: values.title,
        description: values.description || undefined,
        startTime: values.startTime,
        duration: values.duration,
        timezone: values.timezone,
        autoRecording: values.autoRecording,
        studentIds: values.studentIds,
        mentorIds: values.mentorIds,
        groupIds: values.groupIds,
      });
    } else {
      await createMut.mutateAsync({
        title: values.title,
        description: values.description || undefined,
        startTime: values.startTime,
        duration: values.duration,
        timezone: values.timezone,
        autoRecording: values.autoRecording,
        studentIds: values.studentIds,
        mentorIds: values.mentorIds,
        groupIds: values.groupIds,
        useAlternativeHostForMentors: values.useAlternativeHostForMentors,
      });
    }
  };

  const meetings = meetingsQ.data ?? [];
  const connected = statusQ.data?.connected ?? false;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-foreground text-xl font-semibold tracking-tight sm:text-2xl">
            Zoom Meetings
          </h1>
          <p className="text-muted-foreground text-sm">
            Create external Zoom meetings with automatic registration, exact
            attendance sync, and cloud recording sync.
          </p>
        </div>

        <Button
          disabled={!connected}
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
        >
          <Plus className="mr-1.5 h-4 w-4" />
          New Meeting
        </Button>
      </div>

      <Tabs defaultValue="meetings" className="space-y-4">
        <TabsList>
          <TabsTrigger value="meetings">Meetings ({meetings.length})</TabsTrigger>
          <TabsTrigger value="settings">Zoom Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="meetings" className="space-y-4">
          {!connected && !statusQ.isLoading && (
            <ZoomConnectionCard />
          )}

          {meetingsQ.isLoading ? (
            <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading meetings...
            </div>
          ) : meetings.length === 0 ? (
            <div className="text-muted-foreground rounded-md border border-dashed py-12 text-center text-sm">
              No Zoom meetings yet.{" "}
              {connected
                ? "Click New Meeting to schedule your first session."
                : "Connect your Zoom account first to create meetings."}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Meeting</TableHead>
                    <TableHead>Schedule</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Registrations</TableHead>
                    <TableHead>Attendance</TableHead>
                    <TableHead>Recording</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {meetings.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="min-w-[200px]">
                        <div className="font-medium">{m.title}</div>
                        <div className="text-muted-foreground font-mono text-xs">
                          ID: {m.zoomMeetingId}
                        </div>
                        {m.mentors.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {m.mentors.map((mentor) => (
                              <Badge
                                key={mentor.userId}
                                variant="outline"
                                className="text-[10px]"
                              >
                                {mentor.zoomRegisteredName}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        <div>{formatMeetingDateTime(m.startTime, m.timezone)}</div>
                        <div className="text-muted-foreground">
                          {m.duration} min · {m.timezone}
                        </div>
                      </TableCell>
                      <TableCell>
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
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        <span className="font-medium text-emerald-600">
                          {m.approvedCount} approved
                        </span>
                        {m.failedCount > 0 && (
                          <span className="text-destructive ml-1.5 font-medium">
                            / {m.failedCount} failed
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <SyncBadge status={m.attendanceSyncStatus} />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <SyncBadge status={m.recordingSyncStatus} />
                          {m.recordingCount > 0 && (
                            <span className="text-muted-foreground text-xs">
                              ({m.recordingCount})
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {m.status !== "cancelled" && (
                            <ZoomJoinButton
                              label="Start"
                              size="sm"
                              fetchUrl={async () => {
                                const res = await startMut.mutateAsync({
                                  id: m.id,
                                });
                                return res.startUrl;
                              }}
                            />
                          )}
                          {m.failedCount > 0 && m.status !== "cancelled" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={retryMut.isPending}
                              onClick={() => retryMut.mutate({ id: m.id })}
                            >
                              <RefreshCw className="mr-1 h-3.5 w-3.5" />
                              Retry
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setParticipantsMeetingId(m.id)}
                          >
                            <Users className="mr-1 h-3.5 w-3.5" />
                            Participants
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setAttendanceMeeting({ id: m.id, title: m.title })
                            }
                          >
                            <ClipboardCheck className="mr-1 h-3.5 w-3.5" />
                            Attendance
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setRecordingsMeeting({ id: m.id, title: m.title })
                            }
                          >
                            <Film className="mr-1 h-3.5 w-3.5" />
                            Recordings
                          </Button>
                          {m.status !== "cancelled" && (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label="Edit meeting"
                                onClick={() => {
                                  setEditing({
                                    id: m.id,
                                    title: m.title,
                                    description: m.description,
                                    startTime: m.startTime,
                                    duration: m.duration,
                                    timezone: m.timezone,
                                    autoRecording: m.autoRecording,
                                    studentIds: m.studentIds,
                                    mentorIds: m.mentorIds,
                                    groupIds: m.groupIds,
                                  });
                                  setFormOpen(true);
                                }}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label="Cancel meeting"
                                disabled={deleteMut.isPending}
                                onClick={() => deleteMut.mutate({ id: m.id })}
                              >
                                <Trash2 className="text-destructive h-4 w-4" />
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="settings">
          <ZoomConnectionCard />
        </TabsContent>
      </Tabs>

      <ZoomMeetingFormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditing(null);
        }}
        editingMeeting={editing}
        altHostEnabledByEnv={statusQ.data?.altHostEnabledByEnv ?? false}
        isSubmitting={createMut.isPending || updateMut.isPending}
        onSubmit={handleFormSubmit}
      />

      <ZoomParticipantsDialog
        meetingId={participantsMeetingId}
        open={Boolean(participantsMeetingId)}
        onOpenChange={(open) => !open && setParticipantsMeetingId(null)}
        onRetried={() => void meetingsQ.refetch()}
      />

      <ZoomAttendanceDialog
        meetingId={attendanceMeeting?.id ?? null}
        meetingTitle={attendanceMeeting?.title}
        open={Boolean(attendanceMeeting)}
        onOpenChange={(open) => !open && setAttendanceMeeting(null)}
        onSynced={() => void meetingsQ.refetch()}
      />

      <ZoomRecordingsDialog
        meetingId={recordingsMeeting?.id ?? null}
        meetingTitle={recordingsMeeting?.title}
        isOwner={true}
        open={Boolean(recordingsMeeting)}
        onOpenChange={(open) => !open && setRecordingsMeeting(null)}
        onSynced={() => void meetingsQ.refetch()}
      />
    </div>
  );
}
