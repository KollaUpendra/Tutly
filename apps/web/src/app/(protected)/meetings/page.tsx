"use client";

import { useAuthSession } from "@/components/auth/ProtectedShell";
import PageLoader from "@/components/loader/PageLoader";
import { InstructorMeetingsDashboard } from "@/components/zoom/InstructorMeetingsDashboard";
import { ParticipantMeetingsDashboard } from "@/components/zoom/ParticipantMeetingsDashboard";

export default function MeetingsPage() {
  const { user, isPending } = useAuthSession();

  if (isPending || !user) return <PageLoader />;

  if (
    user.role === "INSTRUCTOR" ||
    user.role === "ADMIN" ||
    user.role === "SUPER_ADMIN"
  ) {
    return <InstructorMeetingsDashboard />;
  }

  return (
    <ParticipantMeetingsDashboard
      role={user.role === "MENTOR" ? "MENTOR" : "STUDENT"}
    />
  );
}
