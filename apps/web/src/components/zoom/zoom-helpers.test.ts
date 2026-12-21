import { describe, expect, it, vi } from "vitest";

import {
  buildAttendanceCsv,
  formatMinutes,
  openZoomUrlSafely,
  toDateTimeLocalValue,
  validateMeetingForm,
  type MeetingFormValues,
  type PopupTabLike,
} from "./zoom-helpers";

function validForm(overrides: Partial<MeetingFormValues> = {}): MeetingFormValues {
  return {
    title: "Live React Hooks Workshop",
    description: "Deep dive",
    startTime: "2026-06-15T18:30",
    duration: 90,
    timezone: "Asia/Kolkata",
    autoRecording: "cloud",
    studentIds: ["stu-1"],
    mentorIds: ["men-1"],
    groupIds: [],
    useAlternativeHostForMentors: false,
    ...overrides,
  };
}

describe("openZoomUrlSafely (popup-blocker-safe Join button)", () => {
  it("opens the tab synchronously before awaiting fetchUrl and navigates it on success", async () => {
    const order: string[] = [];
    const tab: PopupTabLike = {
      location: { href: "" },
      close: vi.fn(),
    };

    const result = await openZoomUrlSafely({
      openTab: () => {
        order.push("openTab");
        return tab;
      },
      fetchUrl: async () => {
        order.push("fetchUrl:start");
        await Promise.resolve();
        order.push("fetchUrl:done");
        return "https://zoom.us/w/123?tk=abc";
      },
      onError: vi.fn(),
    });

    expect(order).toEqual(["openTab", "fetchUrl:start", "fetchUrl:done"]);
    expect(tab.location.href).toBe("https://zoom.us/w/123?tk=abc");
    expect(tab.close).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, url: "https://zoom.us/w/123?tk=abc" });
  });

  it("closes the blank tab and reports error when fetchUrl fails", async () => {
    const tab: PopupTabLike = {
      location: { href: "" },
      close: vi.fn(),
    };
    const onError = vi.fn();

    const result = await openZoomUrlSafely({
      openTab: () => tab,
      fetchUrl: async () => {
        throw new Error("This meeting has been cancelled");
      },
      onError,
    });

    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith("This meeting has been cancelled");
    expect(result).toEqual({ ok: false });
  });
});

describe("validateMeetingForm", () => {
  it("accepts a valid meeting form", () => {
    const res = validateMeetingForm(validForm());
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual({});
  });

  it("rejects empty title, missing date/time, and out-of-range duration", () => {
    const res = validateMeetingForm(
      validForm({ title: "   ", startTime: "", duration: 2 }),
    );
    expect(res.valid).toBe(false);
    expect(res.errors.title).toBeDefined();
    expect(res.errors.startTime).toBeDefined();
    expect(res.errors.duration).toBeDefined();
  });

  it("rejects duration above 1440 minutes", () => {
    const res = validateMeetingForm(validForm({ duration: 2000 }));
    expect(res.valid).toBe(false);
    expect(res.errors.duration).toBeDefined();
  });
});

describe("formatting & CSV export helpers", () => {
  it("formats minutes stayed cleanly", () => {
    expect(formatMinutes(45.26)).toBe("45.3 min");
    expect(formatMinutes(null)).toBe("0 min");
  });

  it("formats UTC Date to IST datetime-local string", () => {
    expect(
      toDateTimeLocalValue("2026-06-15T13:00:00.000Z", "Asia/Kolkata"),
    ).toBe("2026-06-15T18:30");
  });

  it("builds valid CSV with escaped quotes", () => {
    const csv = buildAttendanceCsv([
      {
        name: 'Alice "A" Rao',
        username: "ALICE",
        email: "alice@ex.com",
        participantRole: "student",
        totalDurationMinutes: 50,
        attendancePercent: 83,
        sessionCount: 2,
        status: "present",
        matchedBy: "registrant_id",
      },
    ]);
    expect(csv).toContain("Minutes Stayed");
    expect(csv).toContain('"Alice ""A"" Rao"');
    expect(csv).toContain('"present"');
  });
});
