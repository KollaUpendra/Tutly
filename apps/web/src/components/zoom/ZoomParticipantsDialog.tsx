"use client";

import { Loader2, RefreshCw } from "lucide-react";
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

interface ZoomParticipantsDialogProps {
  meetingId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRetried?: () => void;
}

export function ZoomParticipantsDialog({
  meetingId,
  open,
  onOpenChange,
  onRetried,
}: ZoomParticipantsDialogProps) {
  const detailQ = api.zoom.getMeeting.useQuery(
    { id: meetingId ?? "" },
    { enabled: open && Boolean(meetingId) },
  );

  const retryMut = api.zoom.retryRegistrations.useMutation({
    onSuccess: async (res) => {
      toast.success(
        `Retried registrations: ${res.approved} approved, ${res.failed} failed.`,
      );
      await detailQ.refetch();
      onRetried?.();
    },
    onError: (err) => toast.error(err.message),
  });

  const detail = detailQ.data;
  const participants =
    (detail && "participants" in detail ? detail.participants : undefined) ?? [];
  const failedCount = participants.filter(
    (p) => p.registrationStatus === "failed",
  ).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-4xl overflow-y-auto">
        <DialogHeader className="flex flex-row items-start justify-between gap-4 space-y-0 pr-6">
          <div>
            <DialogTitle>
              Registered Participants — {detail?.title ?? "Meeting"}
            </DialogTitle>
            <DialogDescription>
              Exact names registered with Zoom. Promote mentors tagged{" "}
              <code>(Mentor)</code> to co-host inside Zoom.
            </DialogDescription>
          </div>
          {failedCount > 0 && (
            <Button
              size="sm"
              disabled={!meetingId || retryMut.isPending}
              onClick={() => meetingId && retryMut.mutate({ id: meetingId })}
            >
              {retryMut.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Retry Failed ({failedCount})
            </Button>
          )}
        </DialogHeader>

        {detailQ.isLoading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading participants...
          </div>
        ) : participants.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-sm">
            No participants assigned to this meeting.
          </p>
        ) : (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Zoom Registered Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {participants.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <div className="font-medium">{p.name}</div>
                      <div className="text-muted-foreground text-xs">
                        {p.email ?? p.username}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize">
                        {p.participantRole}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {p.zoomRegisteredName}
                    </TableCell>
                    <TableCell>
                      {p.registrationStatus === "approved" ? (
                        <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                          Approved
                        </Badge>
                      ) : p.registrationStatus === "failed" ? (
                        <Badge variant="destructive">Failed</Badge>
                      ) : (
                        <Badge variant="secondary" className="capitalize">
                          {p.registrationStatus}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-destructive max-w-xs truncate text-xs">
                      {p.lastError ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
