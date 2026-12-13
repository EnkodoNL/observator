// SPDX-License-Identifier: FSL-1.1-ALv2
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CircleNotchIcon } from "@phosphor-icons/react/ssr";

const EVERY = 5000;

/** Asks the server again while the tab is in view, so the first report shows up by itself. */
export function AwaitFirstBuild() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, EVERY);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <p className="flex items-center gap-2 text-sm text-foreground" role="status">
      <CircleNotchIcon className="size-4 shrink-0 motion-safe:animate-spin" />
      Waiting for the first build. This page updates by itself.
    </p>
  );
}
