"use client";

import { useAuthSession } from "@/components/auth/ProtectedShell";
import PageLoader from "@/components/loader/PageLoader";
import NoDataFound from "@/components/NoDataFound";
import { InstructorMeetingsDashboard } from "@/components/zoom/InstructorMeetingsDashboard";
import { ParticipantMeetingsDashboard } from "@/components/zoom/ParticipantMeetingsDashboard";

export default function TutorMeetingsPage() {
  const { user, isPending } = useAuthSession();

  if (isPending || !user) return <PageLoader />;

  if (
    user.role === "INSTRUCTOR" ||
    user.role === "ADMIN" ||
    user.role === "SUPER_ADMIN"
  ) {
    return <InstructorMeetingsDashboard />;
  }

  if (user.role === "MENTOR") {
    return <ParticipantMeetingsDashboard role="MENTOR" />;
  }

  return <NoDataFound message="Not found" />;
}
