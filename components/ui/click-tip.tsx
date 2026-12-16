"use client";

/**
 * A one- or two-sentence explanation that opens on hover, on keyboard focus, and on click or tap.
 * `HoverTooltip` opens on hover and focus only, so on a phone it says nothing: use this wherever
 * the message is the only place a thing is explained.
 *
 * The trigger is a button of its own, so it cannot wrap a control that already does something
 * on click. Those keep `HoverTooltip`.
 */
import { useId, useState } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

/** The trigger look for words that carry a tip. */
export const TIP_TEXT =
  "decoration-muted-foreground/40 underline decoration-dotted underline-offset-4";

/** The trigger look for a bare "i". */
export const TIP_DOT =
  "text-muted-foreground border-apollo-border-strong inline-flex size-[15px] items-center justify-center rounded-full border text-[10px] font-medium";

export function ClickTip({
  text,
  body,
  card = false,
  side = "top",
  sideOffset,
  label,
  className,
  children,
}: {
  /** The tip's words, and the trigger's description. Optional only with `body`, when the
   *  trigger's own content already says it (e.g. an sr-only copy of the body). */
  text?: string;
  /** Richer content in place of `text` on screen; `text` stays the trigger's description. */
  body?: React.ReactNode;
  /** A light card (surface, border, shadow) in place of the dark tip, for longer content. */
  card?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  /** Accessible name, for a trigger with no words of its own (an icon, a glyph). */
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        type="button"
        aria-label={label}
        aria-describedby={open && text ? id : undefined}
        className={cn("cursor-help", className)}
        // Default-prevented so Radix does not toggle: a click on a tip the pointer already
        // opened would otherwise close it.
        onClick={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") setOpen(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setOpen(false);
        }}
      >
        {children}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side={side}
          sideOffset={sideOffset ?? (card ? 10 : 6)}
          collisionPadding={8}
          // Focus stays on the trigger both ways; handing it back on close would reopen the tip.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          className={
            card
              ? "border-apollo-border-strong bg-apollo-surface text-foreground pointer-events-none z-50 w-[340px] max-w-[calc(100vw-16px)] rounded-[10px] border px-3.5 py-3 text-[13px] leading-normal whitespace-normal shadow-[0_8px_24px_rgba(42,36,33,0.16)] outline-none"
              : "pointer-events-none z-50 w-max max-w-[320px] rounded bg-zinc-900 px-2.5 py-1 text-[11px] leading-snug font-medium whitespace-normal text-white shadow outline-none"
          }
        >
          {body ? (
            <>
              {text && (
                <span id={id} className="sr-only">
                  {text}
                </span>
              )}
              {body}
            </>
          ) : (
            <span id={id}>{text}</span>
          )}
          {card ? null : <PopoverPrimitive.Arrow className="fill-zinc-900" />}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
