import Link from "next/link";
import type { DragEvent, MouseEvent } from "react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import { usePathname, useRouter } from "next/navigation";
import { getMessageDragData } from "@/lib/messages/drag-utils";
import { useSelectedMailbox } from "./mailbox-provider";
import { useSidebar } from "./sidebar-state";
import { useCompose } from "./compose/compose-context";
import { Tooltip } from "./ui/tooltip";
import {
  preloadMailboxPage,
  waitForNavigationProgress,
} from "./components-nav-utils";
import type { NavLink } from "./components-nav-types";

type Props = {
  link: NavLink,
  iconClassName?: string,
  labelClassName?: string,
  wrap?: boolean
}
export function NavItem({ link, iconClassName, labelClassName, wrap }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const { openComposer } = useCompose();
  const { selectedMailbox } = useSelectedMailbox();
  const { minimal } = useSidebar();
  const [dragOver, setDragOver] = useState(false);
  const [navigationProgress, setNavigationProgress] = useState<number | null>(
    null,
  );

  useEffect(() => {
    if (navigationProgress === null) return;
    setNavigationProgress(100);
    const timer = window.setTimeout(() => setNavigationProgress(null), 220);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  if (!link.href) {
    return <span className="flex-1" />;
  }

  const Icon = link.icon;
  if (!Icon) return null;
  const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
  const classes = cn(
    "flex h-9 items-center gap-3 rounded-lg text-sm text-neutral-600 transition-colors max-md:min-h-11 max-md:text-base",
    !minimal && "mx-3",
    minimal && "relative mx-auto w-10 justify-center px-0",
    active ? "bg-neutral-200/70 text-neutral-900 font-medium" : "hover:bg-neutral-200/50 hover:text-neutral-900",
    dragOver && "bg-neutral-200 text-neutral-900 ring-1 ring-neutral-300",
    link.primary &&
    "mb-4 h-10 rounded-xl bg-blue-600 px-4 font-medium text-white hover:bg-blue-700 hover:text-white",
    link.count && "font-medium text-neutral-900",
    link.primary && minimal && "h-11 w-11 rounded-2xl px-0",
    wrap && !minimal && "h-auto min-h-9 items-start py-2",
  );
  const dropProps = link.onMessageDrop
    ? {
      onDragOver: (event: DragEvent) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragOver(true);
      },
      onDragLeave: () => setDragOver(false),
      onDrop: (event: DragEvent) => {
        const payload = getMessageDragData(event.dataTransfer);
        setDragOver(false);
        if (!payload) return;
        event.preventDefault();
        link.onMessageDrop?.(payload.messageIds);
      },
    }
    : {};

  if (link.href === "/compose") {
    const composeButton = (
      <button
        type="button"
        onClick={openComposer}
        className={classes}
        aria-label={minimal ? link.label : undefined}
        {...dropProps}
      >
        {minimal && (
          <Icon
            size={19}
            style={{ color: link.iconColor }}
            className={iconClassName}
            strokeWidth={2}
          />
        )}
        {!minimal && <span className={cn("flex-1", typeof link.count === "number" && link.count > 0 && "font-medium")}>{link.label}</span>}
        {!minimal && typeof link.count === "number" && link.count > 0 && (
          <span className="ml-auto rounded-full text-xs font-medium text-neutral-500">
            {link.count > 99 ? "99+" : link.count}
          </span>
        )}
        {minimal && typeof link.count === "number" && link.count > 0 && (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-blue-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
            {link.count > 99 ? "99+" : link.count}
          </span>
        )}
      </button>
    );
    return minimal && link.label ? <Tooltip label={link.label} placement="right" className="mx-auto">{composeButton}</Tooltip> : composeButton;
  }

  async function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (
      !link.preloadMessages ||
      active ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    setNavigationProgress(12);
    const timer = window.setInterval(() => {
      setNavigationProgress((current) =>
        current === null ? 12 : Math.min(90, current + 8),
      );
    }, 80);
    try {
      router.prefetch(link.href!);
      await Promise.all([
        preloadMailboxPage(link.href!, selectedMailbox?.id),
        waitForNavigationProgress(),
      ]);
      setNavigationProgress(100);
      await waitForNavigationProgress(160);
      router.push(link.href!);
    } catch {
      setNavigationProgress(null);
    } finally {
      window.clearInterval(timer);
    }
  }

  const navLink = (
    <Link
      href={link.href}
      onClick={navigate}
      aria-label={minimal ? link.label : undefined}
      className={cn(!minimal && "px-3", classes)}
      {...dropProps}
    >
      {/* The expanded sidebar is text only; icons stay for the collapsed rail and for coloured folders. */}
      {(minimal || link.iconColor) && (
        <Icon
          style={{ color: link.iconColor }}
          size={minimal ? 16 : 14}
          strokeWidth={2}
          className={cn(minimal && "max-md:h-5 max-md:w-5", wrap && !minimal && "mt-0.5 shrink-0", iconClassName)}
        />
      )}
      {!minimal && <span className={cn("flex-1", wrap && "min-w-0 break-words leading-5 max-md:leading-6", labelClassName, typeof link.count === "number" && link.count > 0 && "font-medium")}>{link.label}</span>}
      {!minimal && typeof link.count === "number" && link.count > 0 && (
        <span className={cn("ml-auto rounded-full text-xs font-medium text-neutral-500", wrap && "shrink-0 py-0 leading-5")}>
          {link.count > 99 ? "99+" : link.count}
        </span>
      )}
      {minimal && typeof link.count === "number" && link.count > 0 && (
        <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-blue-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {link.count > 99 ? "99+" : link.count}
        </span>
      )}
    </Link>
  );

  return (
    <>
      {navigationProgress !== null && (
        <div className="fixed inset-x-0 top-0 z-[120] h-0.5 bg-transparent">
          <div
            className="h-full bg-blue-600 transition-[width] duration-100 ease-out"
            style={{ width: `${navigationProgress}%` }}
          />
        </div>
      )}
      {minimal && link.label ? <Tooltip label={link.label} placement="right" className="mx-auto">{navLink}</Tooltip> : navLink}
    </>
  );
}
