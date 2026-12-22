"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const NAV_ITEMS = [
  { href: "/", label: "Overview", match: (p: string) => p === "/" },
  {
    href: "/dashboard",
    label: "Contributor Dashboard",
    match: (p: string) => p.startsWith("/dashboard"),
  },
  {
    href: "/maintainer",
    label: "Maintainer View",
    match: (p: string) => p.startsWith("/maintainer"),
  },
];

export function SiteHeader() {
  const pathname = usePathname() ?? "/";
  const headerRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const header = headerRef.current;
    const inner = innerRef.current;
    const menu = menuRef.current;
    if (!header || !inner || !menu) return;

    const measure = () => {
      header.classList.add("is-measuring", "is-wide");
      menu.removeAttribute("popover");

      const fits = inner.scrollWidth <= inner.clientWidth + 1;
      header.classList.toggle("is-wide", fits);

      if (fits) {
        menu.removeAttribute("popover");
        setMenuOpen(false);
      } else {
        menu.setAttribute("popover", "auto");
      }

      header.classList.remove("is-measuring");
    };

    const handleToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      setMenuOpen(toggleEvent.newState === "open");
    };

    menu.addEventListener("toggle", handleToggle);

    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(header);
    measure();

    return () => {
      observer.disconnect();
      menu.removeEventListener("toggle", handleToggle);
    };
  }, [pathname]);

  const closeMenuIfPopover = () => {
    const menu = menuRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (menu && menu.hasAttribute("popover")) {
      try {
        menu.hidePopover?.();
      } catch {
        // Ignore if not open
      }
    }
  };

  return (
    <header ref={headerRef} className="site-header is-wide">
      <div ref={innerRef} className="header-inner">
        <Link
          href="/"
          className="inline-flex items-center gap-2 font-semibold tracking-tight text-lg no-underline text-[var(--text-primary)] btn-target px-1"
        >
          <svg
            aria-hidden="true"
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 2L3 7v6c0 5 3.8 8.7 9 10 5.2-1.3 9-5 9-10V7l-9-5z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
          <span>ProofLayer</span>
        </Link>

        <nav aria-label="Primary" className="flex items-center">
          <button
            type="button"
            className="menu-button btn-target inline-flex items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-medium text-[var(--text-primary)]"
            popoverTarget="primary-nav-menu"
            aria-expanded={menuOpen}
            aria-controls="primary-nav-menu"
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
            <span>Menu</span>
          </button>

          <div ref={menuRef} id="primary-nav-menu" className="site-menu">
            <ul className="site-menu-list">
              {NAV_ITEMS.map((item) => {
                const active = item.match(pathname);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={closeMenuIfPopover}
                      className="btn-target inline-flex items-center rounded-md px-3 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    >
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </nav>
      </div>
    </header>
  );
}
