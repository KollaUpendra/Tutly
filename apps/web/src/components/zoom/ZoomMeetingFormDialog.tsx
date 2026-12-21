"use client";

import { useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";

import { Badge } from "@tutly/ui/badge";
import { Button } from "@tutly/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tutly/ui/dialog";
import { Input } from "@tutly/ui/input";
import { Label } from "@tutly/ui/label";
import { ScrollArea } from "@tutly/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tutly/ui/select";
import { Switch } from "@tutly/ui/switch";
import { Textarea } from "@tutly/ui/textarea";

import { api } from "@/trpc/react";

import {
  COMMON_TIMEZONES,
  toDateTimeLocalValue,
  validateMeetingForm,
  type MeetingFormErrors,
  type MeetingFormValues,
} from "./zoom-helpers";

export interface EditableZoomMeeting {
  id: string;
  title: string;
  description: string | null;
  startTime: Date | string;
  duration: number;
  timezone: string;
  autoRecording: "cloud" | "none";
  studentIds: string[];
  mentorIds: string[];
  groupIds: string[];
}

interface ZoomMeetingFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingMeeting?: EditableZoomMeeting | null;
  altHostEnabledByEnv?: boolean;
  isSubmitting: boolean;
  onSubmit: (values: MeetingFormValues) => Promise<void>;
}

function buildInitialValues(
  editingMeeting?: EditableZoomMeeting | null,
): MeetingFormValues {
  if (editingMeeting) {
    return {
      title: editingMeeting.title,
      description: editingMeeting.description ?? "",
      startTime: toDateTimeLocalValue(
        editingMeeting.startTime,
        editingMeeting.timezone,
      ),
      duration: editingMeeting.duration,
      timezone: editingMeeting.timezone,
      autoRecording: editingMeeting.autoRecording,
      studentIds: editingMeeting.studentIds,
      mentorIds: editingMeeting.mentorIds,
      groupIds: editingMeeting.groupIds,
      useAlternativeHostForMentors: false,
    };
  }
  const nextHour = new Date(Date.now() + 60 * 60 * 1000);
  return {
    title: "",
    description: "",
    startTime: toDateTimeLocalValue(nextHour, "Asia/Kolkata"),
    duration: 60,
    timezone: "Asia/Kolkata",
    autoRecording: "cloud",
    studentIds: [],
    mentorIds: [],
    groupIds: [],
    useAlternativeHostForMentors: false,
  };
}

function MeetingFormBody({
  editingMeeting,
  altHostEnabledByEnv,
  isSubmitting,
  onCancel,
  onSubmit,
}: {
  editingMeeting?: EditableZoomMeeting | null;
  altHostEnabledByEnv: boolean;
  isSubmitting: boolean;
  onCancel: () => void;
  onSubmit: (values: MeetingFormValues) => Promise<void>;
}) {
  const [values, setValues] = useState<MeetingFormValues>(() =>
    buildInitialValues(editingMeeting),
  );
  const [errors, setErrors] = useState<MeetingFormErrors>({});
  const [userSearch, setUserSearch] = useState("");

  const optionsQ = api.zoom.listAssignableOptions.useQuery();

  const query = userSearch.trim().toLowerCase();

  const filteredStudents = useMemo(
    () =>
      (optionsQ.data?.students ?? []).filter(
        (u) =>
          !query ||
          u.name.toLowerCase().includes(query) ||
          u.username.toLowerCase().includes(query) ||
          (u.email ?? "").toLowerCase().includes(query),
      ),
    [optionsQ.data?.students, query],
  );

  const filteredMentors = useMemo(
    () =>
      (optionsQ.data?.mentors ?? []).filter(
        (u) =>
          !query ||
          u.name.toLowerCase().includes(query) ||
          u.username.toLowerCase().includes(query) ||
          (u.email ?? "").toLowerCase().includes(query),
      ),
    [optionsQ.data?.mentors, query],
  );

  const filteredGroups = useMemo(
    () =>
      (optionsQ.data?.groups ?? []).filter(
        (g) => !query || g.name.toLowerCase().includes(query),
      ),
    [optionsQ.data?.groups, query],
  );

  const toggleId = (
    field: "studentIds" | "mentorIds" | "groupIds",
    id: string,
  ) => {
    setValues((prev) => {
      const exists = prev[field].includes(id);
      return {
        ...prev,
        [field]: exists
          ? prev[field].filter((x) => x !== id)
          : [...prev[field], id],
      };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateMeetingForm(values);
    setErrors(validation.errors);
    if (!validation.valid) return;
    await onSubmit(values);
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="zoom-title">Title *</Label>
        <Input
          id="zoom-title"
          value={values.title}
          onChange={(e) => setValues((p) => ({ ...p, title: e.target.value }))}
          placeholder="e.g. Week 4 Live DSA Session"
        />
        {errors.title && (
          <p className="text-destructive text-xs">{errors.title}</p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="zoom-description">Description</Label>
        <Textarea
          id="zoom-description"
          value={values.description}
          onChange={(e) =>
            setValues((p) => ({ ...p, description: e.target.value }))
          }
          rows={2}
          placeholder="Topics covered, pre-reading links..."
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5 sm:col-span-1">
          <Label htmlFor="zoom-start">Date &amp; Time *</Label>
          <Input
            id="zoom-start"
            type="datetime-local"
            value={values.startTime}
            onChange={(e) =>
              setValues((p) => ({ ...p, startTime: e.target.value }))
            }
          />
          {errors.startTime && (
            <p className="text-destructive text-xs">{errors.startTime}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="zoom-timezone">Timezone *</Label>
          <Select
            value={values.timezone}
            onValueChange={(tz) => setValues((p) => ({ ...p, timezone: tz }))}
          >
            <SelectTrigger id="zoom-timezone">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COMMON_TIMEZONES.map((tz) => (
                <SelectItem key={tz} value={tz}>
                  {tz}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="zoom-duration">Duration (min) *</Label>
          <Input
            id="zoom-duration"
            type="number"
            min={5}
            max={1440}
            value={values.duration}
            onChange={(e) =>
              setValues((p) => ({
                ...p,
                duration: Number(e.target.value),
              }))
            }
          />
          {errors.duration && (
            <p className="text-destructive text-xs">{errors.duration}</p>
          )}
        </div>
      </div>

      <div className="bg-muted/30 flex items-center justify-between rounded-md border px-3 py-2.5">
        <div>
          <Label htmlFor="zoom-cloud-rec" className="text-sm font-medium">
            Auto Cloud Recording
          </Label>
          <p className="text-muted-foreground text-xs">
            Automatically record to Zoom Cloud and sync after meeting ends
            (falls back gracefully if plan does not support it).
          </p>
        </div>
        <Switch
          id="zoom-cloud-rec"
          checked={values.autoRecording === "cloud"}
          onCheckedChange={(checked) =>
            setValues((p) => ({
              ...p,
              autoRecording: checked ? "cloud" : "none",
            }))
          }
        />
      </div>

      {!editingMeeting && altHostEnabledByEnv && (
        <div className="bg-muted/30 flex items-center justify-between rounded-md border px-3 py-2.5">
          <div>
            <Label htmlFor="zoom-alt-host" className="text-sm font-medium">
              Assign Mentors as Alternative Hosts
            </Label>
            <p className="text-muted-foreground text-xs">
              Requires mentors to share a licensed Zoom account. Falls back
              automatically if Zoom returns error 1114/1115.
            </p>
          </div>
          <Switch
            id="zoom-alt-host"
            checked={values.useAlternativeHostForMentors}
            onCheckedChange={(checked) =>
              setValues((p) => ({
                ...p,
                useAlternativeHostForMentors: checked,
              }))
            }
          />
        </div>
      )}

      {/* Participant Multi-select */}
      <div className="space-y-3 rounded-md border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-sm font-semibold">Assign Participants</Label>
          <div className="flex items-center gap-2 text-xs">
            <Badge variant="secondary">{values.groupIds.length} groups</Badge>
            <Badge variant="secondary">
              {values.mentorIds.length} mentors
            </Badge>
            <Badge variant="secondary">
              {values.studentIds.length} students
            </Badge>
          </div>
        </div>

        <div className="relative">
          <Search className="text-muted-foreground absolute top-2.5 left-2.5 h-4 w-4" />
          <Input
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Search students, mentors, or courses/groups..."
            className="pl-8"
          />
        </div>

        {optionsQ.isLoading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-4 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading participants...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Groups / Courses */}
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium uppercase">
                Courses / Groups
              </p>
              <ScrollArea className="h-36 rounded border p-2">
                {filteredGroups.length === 0 ? (
                  <p className="text-muted-foreground text-xs">No groups</p>
                ) : (
                  <div className="space-y-1.5">
                    {filteredGroups.map((g) => (
                      <label
                        key={g.id}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={values.groupIds.includes(g.id)}
                          onChange={() => toggleId("groupIds", g.id)}
                        />
                        <span className="truncate">{g.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>

            {/* Mentors */}
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium uppercase">
                Mentors (Co-hosts)
              </p>
              <ScrollArea className="h-36 rounded border p-2">
                {filteredMentors.length === 0 ? (
                  <p className="text-muted-foreground text-xs">No mentors</p>
                ) : (
                  <div className="space-y-1.5">
                    {filteredMentors.map((m) => (
                      <label
                        key={m.id}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={values.mentorIds.includes(m.id)}
                          onChange={() => toggleId("mentorIds", m.id)}
                        />
                        <span className="truncate">{m.name || m.username}</span>
                      </label>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>

            {/* Students */}
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium uppercase">
                Students
              </p>
              <ScrollArea className="h-36 rounded border p-2">
                {filteredStudents.length === 0 ? (
                  <p className="text-muted-foreground text-xs">No students</p>
                ) : (
                  <div className="space-y-1.5">
                    {filteredStudents.map((s) => (
                      <label
                        key={s.id}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={values.studentIds.includes(s.id)}
                          onChange={() => toggleId("studentIds", s.id)}
                        />
                        <span className="truncate">{s.name || s.username}</span>
                      </label>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>
          </div>
        )}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting && (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          )}
          {editingMeeting ? "Save Changes" : "Create Meeting"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ZoomMeetingFormDialog({
  open,
  onOpenChange,
  editingMeeting,
  altHostEnabledByEnv = false,
  isSubmitting,
  onSubmit,
}: ZoomMeetingFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editingMeeting ? "Edit Zoom Meeting" : "Create Zoom Meeting"}
          </DialogTitle>
          <DialogDescription>
            Participants are automatically registered with their website display
            name. Mentors receive the <code>(Mentor)</code> tag for quick
            co-host promotion.
          </DialogDescription>
        </DialogHeader>

        {open && (
          <MeetingFormBody
            key={editingMeeting?.id ?? "new"}
            editingMeeting={editingMeeting}
            altHostEnabledByEnv={altHostEnabledByEnv}
            isSubmitting={isSubmitting}
            onCancel={() => onOpenChange(false)}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
