"use client";

import Image from "next/image";
import Link from "next/link";
import type { Account } from "@tutly/db/browser";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@tutly/ui/accordion";
import { Button } from "@tutly/ui/button";

import { useAuthSession } from "@/components/auth/ProtectedShell";
import { ZoomConnectionCard } from "@/components/zoom/ZoomConnectionCard";

export const ZoomIntegration = (
  _props: { zoom?: Account | undefined },
) => {
  const { user } = useAuthSession();
  const isStaff =
    user?.role === "INSTRUCTOR" ||
    user?.role === "ADMIN" ||
    user?.role === "SUPER_ADMIN";

  return (
    <Accordion type="single" collapsible className="mt-8 w-full">
      <AccordionItem value="zoom">
        <AccordionTrigger className="flex flex-row items-center gap-4 p-4">
          <div className="flex flex-row items-center gap-4">
            <Image
              src="/integrations/zoom.png"
              alt="zoom"
              width={32}
              height={32}
              className="h-8 w-8 rounded-full border"
            />
            <span className="text-lg font-semibold">Zoom</span>
          </div>
        </AccordionTrigger>
        <AccordionContent className="p-4 pt-0">
          {isStaff ? (
            <div className="space-y-3">
              <ZoomConnectionCard />
              <div className="flex justify-end">
                <Button size="sm" variant="outline" asChild>
                  <Link href="/tutor/meetings">Open Zoom Meetings Manager</Link>
                </Button>
              </div>
            </div>
          ) : (
            <div className="bg-card flex items-center justify-between rounded-lg border p-4 shadow-sm">
              <span className="text-foreground/80 text-sm">
                Zoom accounts are connected by instructors. View your assigned
                meetings and recordings on the Meetings page.
              </span>
              <Button size="sm" variant="outline" asChild>
                <Link href="/meetings">My Meetings</Link>
              </Button>
            </div>
          )}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
};
