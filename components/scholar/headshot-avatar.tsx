"use client";

import { useEffect, useState } from "react";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { identityImageEndpoint as deriveIdentityImageEndpoint } from "@/lib/headshot";
import { cn, initials } from "@/lib/utils";

type HeadshotState = "loading" | "image" | "fallback";

const SIZE_CLASS: Record<"sm" | "md" | "lg" | "roster", string> = {
  sm: "size-6",
  md: "h-12 w-12",
  lg: "h-24 w-24 sm:h-28 sm:w-28",
  roster: "h-10 w-10",
};

const FALLBACK_TEXT_CLASS: Record<"sm" | "md" | "lg" | "roster", string> = {
  sm: "text-xs",
  md: "text-sm",
  lg: "text-xl",
  roster: "text-sm",
};

// Deterministic warm two-tone gradient from a name string.
const GRADIENTS = [
  ["#c2a3a3", "#a07575"],
  ["#a3b4c2", "#7590a0"],
  ["#a3c2b4", "#75a08f"],
  ["#c2b4a3", "#a08f75"],
  ["#b4a3c2", "#8f75a0"],
  ["#c2c2a3", "#a0a075"],
  ["#a3b8c2", "#7598a0"],
  ["#c2a3b4", "#a07590"],
];

function nameGradient(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  const [a, b] = GRADIENTS[Math.abs(h) % GRADIENTS.length];
  return `linear-gradient(135deg, ${a}, ${b})`;
}

export function HeadshotAvatar({
  cwid,
  preferredName,
  identityImageEndpoint,
  size,
  className,
  fallbackTone = "gradient",
  alt = "",
}: {
  cwid: string;
  preferredName: string;
  /** #1410 — optional: facet callers omit it to keep the derivable URL off the
   *  payload, and this component rebuilds it from `cwid`. `??` (not `||`) so an
   *  explicit `""` still forces the fallback, preserving existing callers. */
  identityImageEndpoint?: string;
  size: "sm" | "md" | "lg" | "roster";
  className?: string;
  /** No-photo fallback. "gradient" (default): the name-seeded colour circle.
   *  "rail": the taxonomy scholar-card mockup's beige `--apollo-rail` circle
   *  with serif initials in `--apollo-bar`. */
  fallbackTone?: "gradient" | "rail";
  /** Leave empty except for the profile page's own headshot, where the name
   *  tells image search which of the page's many faces is the scholar. */
  alt?: string;
}) {
  const [imgStatus, setImgStatus] = useState<"loading" | "loaded" | "error">(
    "loading"
  );
  const src =
    identityImageEndpoint ?? (cwid ? deriveIdentityImageEndpoint(cwid) : undefined);
  const noImage = !src || !cwid;

  // #1387 — Radix AvatarImage only mounts its <img> on the client, so rendering
  // it during the initial (hydration) render diverges from the server's
  // fallback-only markup → React #418 hydration mismatch. Defer it past mount so
  // the first client render matches SSR (fallback only), then swap the image in.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const dataState: HeadshotState = noImage
    ? "fallback"
    : imgStatus === "loaded"
      ? "image"
      : imgStatus === "error"
        ? "fallback"
        : "loading";

  return (
    <Avatar
      data-headshot-state={dataState}
      className={cn(SIZE_CLASS[size], "shrink-0", className)}
    >
      {mounted && !noImage && (
        <AvatarImage
          src={src}
          // Decorative by default: every headshot is rendered next to the scholar's name as
          // visible text, so naming the image too makes a screen reader announce
          // the name twice. Empty alt drops it from the a11y tree (axe
          // `image-redundant-alt`). #575.
          alt={alt}
          className="aspect-square h-full w-full object-cover object-top"
          onLoadingStatusChange={(s) =>
            setImgStatus(
              s === "loaded" ? "loaded" : s === "error" ? "error" : "loading"
            )
          }
        />
      )}
      <AvatarFallback
        className={
          fallbackTone === "rail"
            ? "bg-apollo-rail text-apollo-bar font-serif text-[17px]"
            : FALLBACK_TEXT_CLASS[size]
        }
        style={
          fallbackTone === "rail"
            ? undefined
            : { background: nameGradient(preferredName), color: "rgba(255,255,255,0.92)" }
        }
        data-fallback-tone={fallbackTone}
      >
        {initials(preferredName)}
      </AvatarFallback>
    </Avatar>
  );
}
