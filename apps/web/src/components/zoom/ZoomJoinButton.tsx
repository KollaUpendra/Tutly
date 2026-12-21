"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@tutly/ui/button";

import { openZoomUrlSafely } from "./zoom-helpers";

interface ZoomJoinButtonProps {
  label?: string;
  disabled?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "destructive";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
  fetchUrl: () => Promise<string>;
}

/**
 * Popup-blocker-safe button for opening external Zoom meetings (`join_url` or
 * fresh `start_url`). Opens a blank tab synchronously in the click handler,
 * then navigates after fetching the authorized URL; closes the tab on error.
 */
export function ZoomJoinButton({
  label = "Join Meeting",
  disabled = false,
  variant = "default",
  size = "sm",
  className,
  fetchUrl,
}: ZoomJoinButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleClick = async () => {
    setLoading(true);
    try {
      await openZoomUrlSafely({
        openTab: () => window.open("", "_blank", "noopener,noreferrer"),
        fetchUrl,
        onError: (msg) => toast.error(msg),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled || loading}
      onClick={() => void handleClick()}
      className={className}
    >
      {loading ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
      )}
      {label}
    </Button>
  );
}
