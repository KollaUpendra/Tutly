"use client";

import { useState } from "react";
import { Film, Loader2, RefreshCw, Trash2 } from "lucide-react";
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

import { api } from "@/trpc/react";

import { formatMeetingDateTime } from "./zoom-helpers";

interface ZoomRecordingsDialogProps {
  meetingId: string | null;
  meetingTitle?: string;
  isOwner: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSynced?: () => void;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} KB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function ZoomRecordingsDialog({
  meetingId,
  meetingTitle,
  isOwner,
  open,
  onOpenChange,
  onSynced,
}: ZoomRecordingsDialogProps) {
  const [activeId, setActiveId] = useState<string | null>(null);

  const recordingsQ = api.zoom.getRecordings.useQuery(
    { id: meetingId ?? "" },
    { enabled: open && Boolean(meetingId) },
  );

  const syncMut = api.zoom.syncRecordings.useMutation({
    onSuccess: async (res) => {
      toast.success(
        res.syncedCount > 0
          ? `Synced ${res.syncedCount} recording file(s).`
          : "No cloud recordings found on Zoom yet.",
      );
      await recordingsQ.refetch();
      onSynced?.();
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMut = api.zoom.deleteRecording.useMutation({
    onSuccess: async () => {
      toast.success("Recording deleted");
      setActiveId(null);
      await recordingsQ.refetch();
      onSynced?.();
    },
    onError: (err) => toast.error(err.message),
  });

  const recordings = recordingsQ.data ?? [];
  const activeRecording =
    recordings.find((r) => r.id === activeId) ??
    recordings.find((r) => r.fileType.toUpperCase() === "MP4") ??
    null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
        <DialogHeader className="flex flex-row items-start justify-between gap-4 space-y-0 pr-6">
          <div>
            <DialogTitle>
              Recordings — {meetingTitle ?? "Meeting"}
            </DialogTitle>
            <DialogDescription>
              Cloud recordings are synced automatically after Zoom finishes
              processing. Streamed through access-controlled endpoints.
            </DialogDescription>
          </div>
          {isOwner && (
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
          )}
        </DialogHeader>

        {recordingsQ.isLoading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading recordings...
          </div>
        ) : recordings.length === 0 ? (
          <div className="text-muted-foreground rounded-md border border-dashed py-10 text-center text-sm">
            No recordings available yet.
            {isOwner && (
              <>
                {" "}
                Click <strong>Sync from Zoom</strong> to check Zoom Cloud.
              </>
            )}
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
                    {activeRecording.title}
                  </div>
                </div>
              )}

            <div className="divide-y rounded-md border">
              {recordings.map((rec) => (
                <div
                  key={rec.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Film className="text-muted-foreground h-5 w-5 shrink-0" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {rec.title}
                      </p>
                      <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                        <Badge variant="outline">{rec.fileType}</Badge>
                        <span>{formatBytes(rec.fileSizeBytes)}</span>
                        {rec.durationSeconds ? (
                          <span>
                            {Math.round(rec.durationSeconds / 60)} min
                          </span>
                        ) : null}
                        <Badge variant="secondary">
                          {rec.storageMode === "stored_file"
                            ? "Stored"
                            : "Cloud"}
                        </Badge>
                        <span>{formatMeetingDateTime(rec.syncedAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {rec.fileType.toUpperCase() === "MP4" ? (
                      <Button
                        size="sm"
                        variant={
                          activeRecording?.id === rec.id
                            ? "default"
                            : "outline"
                        }
                        onClick={() => setActiveId(rec.id)}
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
                    {isOwner && (
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={deleteMut.isPending}
                        onClick={() =>
                          deleteMut.mutate({ recordingId: rec.id })
                        }
                        aria-label="Delete recording"
                      >
                        <Trash2 className="text-destructive h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
