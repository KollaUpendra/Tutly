"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Link2,
  Loader2,
  Unlink,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@tutly/ui/badge";
import { Button } from "@tutly/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tutly/ui/card";

import { api } from "@/trpc/react";

export function ZoomConnectionCard() {
  const searchParams = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const statusQ = api.zoom.getConnectionStatus.useQuery();
  const connectUrlMut = api.zoom.getConnectUrl.useMutation();
  const disconnectMut = api.zoom.disconnect.useMutation({
    onSuccess: async () => {
      toast.success("Zoom account disconnected");
      await statusQ.refetch();
    },
    onError: (err) => toast.error(err.message),
  });

  useEffect(() => {
    const zoomParam = searchParams.get("zoom");
    if (zoomParam === "connected") {
      toast.success("Zoom account connected successfully!");
      void statusQ.refetch();
    } else if (zoomParam === "failed") {
      toast.error("Failed to connect Zoom account. Please try again.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const { url } = await connectUrlMut.mutateAsync();
      window.location.href = url;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to start Zoom OAuth",
      );
      setConnecting(false);
    }
  };

  const data = statusQ.data;
  const status = data?.status ?? "disconnected";

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-lg">
            Zoom Integration Settings
            {status === "connected" && (
              <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                <CheckCircle2 className="mr-1 h-3 w-3" />
                Connected
              </Badge>
            )}
            {status === "reauth_required" && (
              <Badge variant="destructive">
                <AlertTriangle className="mr-1 h-3 w-3" />
                Reconnect Required
              </Badge>
            )}
            {status === "disconnected" && (
              <Badge variant="secondary">
                <XCircle className="mr-1 h-3 w-3" />
                Not Connected
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Connect your personal Zoom account (User-managed OAuth) to create
            meetings, auto-register students &amp; mentors, sync attendance, and
            mirror cloud recordings.
          </CardDescription>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {status === "connected" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={disconnectMut.isPending}
              onClick={() => disconnectMut.mutate()}
            >
              {disconnectMut.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Unlink className="mr-1.5 h-3.5 w-3.5" />
              )}
              Disconnect
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={connecting || statusQ.isLoading}
              onClick={() => void handleConnect()}
              className="bg-[#2D8CFF] text-white hover:bg-[#1a6ed8]"
            >
              {connecting ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Link2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              {status === "reauth_required" ? "Reconnect Zoom" : "Connect Zoom"}
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {data?.zoomEmail && (
          <div className="bg-muted/40 flex flex-wrap items-center gap-4 rounded-md border px-3 py-2 text-sm">
            <div>
              <span className="text-muted-foreground">Account Email: </span>
              <span className="font-medium">{data.zoomEmail}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Plan: </span>
              <Badge variant="outline">
                {(data.zoomAccountType ?? 1) >= 2 ? "Licensed" : "Basic"}
              </Badge>
            </div>
            <div>
              <span className="text-muted-foreground">Present Threshold: </span>
              <span className="font-medium">{data.minAttendancePercent}%</span>
            </div>
            <div>
              <span className="text-muted-foreground">Recording Mode: </span>
              <Badge variant="outline">
                {data.storageMode === "download_to_storage"
                  ? "Mirrored to S3"
                  : "Zoom Cloud Proxy"}
              </Badge>
            </div>
          </div>
        )}

        <div className="rounded-md border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-950 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100">
          <p className="mb-1.5 font-semibold">
            Zoom Web Portal Setup Reminder (one-time per account)
          </p>
          <ul className="list-disc space-y-1 pl-4">
            <li>
              <strong>Co-host:</strong> Turn <strong>ON</strong> so you can
              promote mentors in 2 clicks (Participants → hover mentor → More →
              Make co-host).
            </li>
            <li>
              <strong>Join from your browser link:</strong> Turn{" "}
              <strong>ON</strong> so students can join via Zoom Web Client
              without installing the desktop app.
            </li>
            <li>
              <strong>Allow participants to rename themselves:</strong> Turn{" "}
              <strong>OFF</strong> so website display names &amp;{" "}
              <code>(Mentor)</code> tags stay accurate for attendance sync.
            </li>
            <li>
              <strong>Cloud recording:</strong> Turn <strong>ON</strong>{" "}
              (requires Licensed Zoom plan) for automatic post-meeting recording
              sync.
            </li>
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
