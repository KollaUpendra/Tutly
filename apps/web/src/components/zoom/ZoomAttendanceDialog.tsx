"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@tutly/ui/badge";
import { Button } from "@tutly/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@tutly/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tutly/ui/table";

import { api } from "@/trpc/react";

import {
  buildAttendanceCsv,
  formatMeetingDateTime,
  formatMinutes,
} from "./zoom-helpers";

interface SessionEntry {
  joinTime?: string;
  leaveTime?: string;
  durationSeconds?: number;
  durationMinutes?: number;
}

interface ZoomAttendanceDialogProps {
  meetingId: string | null;
  meetingTitle?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSynced?: () => void;
}

function StatusBadge({ status }: { status: string }) {
  if (status === "present") {
    return (
      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
        Present
      </Badge>
    );
  }
  if (status === "partial") {
    return (
      <Badge className="bg-amber-500 text-white hover:bg-amber-500">
        Partial
      </Badge>
    );
  }
  return <Badge variant="destructive">Absent</Badge>;
}

export function ZoomAttendanceDialog({
  meetingId,
  meetingTitle,
  open,
  onOpenChange,
  onSynced,
}: ZoomAttendanceDialogProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const attendanceQ = api.zoom.getAttendance.useQuery(
    { id: meetingId ?? "" },
    { enabled: open && Boolean(meetingId) },
  );

  const syncMut = api.zoom.syncAttendance.useMutation({
    onSuccess: async (res) => {
      toast.success(
        `Synced ${res.syncedCount} attended, ${res.absentCount} absent, ${res.unmatchedCount} unmatched.`,
      );
      await attendanceQ.refetch();
      onSynced?.();
    },
    onError: (err) => toast.error(err.message),
  });

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExportCsv = () => {
    const rows = attendanceQ.data?.participants ?? [];
    if (rows.length === 0) return;
    const csv = buildAttendanceCsv(rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance-${(meetingTitle ?? "meeting").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const report = attendanceQ.data;
  const participants = report?.participants ?? [];
  const unmatchedGuests = report?.unmatchedGuests ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader className="flex flex-row items-start justify-between gap-4 space-y-0 pr-6">
          <div>
            <DialogTitle>
              Attendance — {report?.meeting.title ?? meetingTitle ?? "Meeting"}
            </DialogTitle>
            <DialogDescription>
              Exact minutes stayed aggregated across all join/leave sessions.
              {report?.meeting.actualDurationMinutes ? (
                <>
                  {" "}
                  Actual duration:{" "}
                  <strong>
                    {formatMinutes(report.meeting.actualDurationMinutes)}
                  </strong>
                  .
                </>
              ) : null}
              {report?.meeting.attendanceSyncedAt ? (
                <>
                  {" "}
                  Last synced:{" "}
                  {formatMeetingDateTime(report.meeting.attendanceSyncedAt)}.
                </>
              ) : null}
            </DialogDescription>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={participants.length === 0}
              onClick={handleExportCsv}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              CSV
            </Button>
            <Button
              size="sm"
              disabled={!meetingId || syncMut.isPending}
              onClick={() => meetingId && syncMut.mutate({ id: meetingId })}
            >
              {syncMut.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Sync from Zoom
            </Button>
          </div>
        </DialogHeader>

        {attendanceQ.isLoading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading attendance report...
          </div>
        ) : participants.length === 0 && unmatchedGuests.length === 0 ? (
          <div className="text-muted-foreground rounded-md border border-dashed py-10 text-center text-sm">
            No attendance synced yet. Click <strong>Sync from Zoom</strong>{" "}
            after the meeting ends (Zoom reports finalize within 1–5 minutes).
          </div>
        ) : (
          <div className="space-y-6">
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Participant</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Minutes Stayed</TableHead>
                    <TableHead>%</TableHead>
                    <TableHead>Sessions</TableHead>
                    <TableHead>Matched By</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {participants.map((row) => {
                    const sessions = Array.isArray(row.sessions)
                      ? (row.sessions as SessionEntry[])
                      : [];
                    const isExpanded = expandedIds.has(row.id);

                    return (
                      <>
                        <TableRow key={row.id}>
                          <TableCell>
                            {sessions.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleExpand(row.id)}
                                className="text-muted-foreground hover:text-foreground"
                                aria-label="Toggle sessions"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="font-medium">{row.name}</div>
                            <div className="text-muted-foreground text-xs">
                              {row.username || row.email}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize">
                              {row.participantRole ?? "—"}
                            </Badge>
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
                            <span className="text-muted-foreground font-mono text-xs">
                              {row.matchedBy}
                            </span>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={row.status} />
                          </TableCell>
                        </TableRow>
                        {isExpanded && sessions.length > 0 && (
                          <TableRow key={`${row.id}-sessions`}>
                            <TableCell colSpan={8} className="bg-muted/30 p-3">
                              <div className="space-y-1 text-xs">
                                <p className="font-semibold">
                                  Join / Leave Sessions
                                </p>
                                {sessions.map((s, idx) => (
                                  <div
                                    key={idx}
                                    className="text-muted-foreground flex flex-wrap gap-4"
                                  >
                                    <span>Session #{idx + 1}</span>
                                    <span>
                                      Joined:{" "}
                                      {s.joinTime
                                        ? formatMeetingDateTime(s.joinTime)
                                        : "—"}
                                    </span>
                                    <span>
                                      Left:{" "}
                                      {s.leaveTime
                                        ? formatMeetingDateTime(s.leaveTime)
                                        : "—"}
                                    </span>
                                    <span className="text-foreground font-medium">
                                      {formatMinutes(s.durationMinutes ?? 0)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {unmatchedGuests.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-sm font-semibold">
                  Unmatched Zoom Guests ({unmatchedGuests.length})
                </h4>
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Zoom Display Name</TableHead>
                        <TableHead>Zoom Email</TableHead>
                        <TableHead>Minutes Stayed</TableHead>
                        <TableHead>Sessions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {unmatchedGuests.map((guest) => (
                        <TableRow key={guest.id}>
                          <TableCell className="font-medium">
                            {guest.rawZoomUserName}
                          </TableCell>
                          <TableCell className="text-muted-foreground text-xs">
                            {guest.rawZoomEmail ?? "—"}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatMinutes(guest.totalDurationMinutes)}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {guest.sessionCount}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
