// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

interface RevealTiming {
  /** Stagger: seconds before the reveal starts. */
  delay?: number;
  /** Seconds the reveal takes. */
  duration?: number;
  /** Where the block reveals from, e.g. `'-12px'` (default: a rise of 8px). */
  fromX?: string;
  fromY?: string;
}

/** The inline style that tunes a `.reveal` / `.reveal-on-view` element (globals.css). */
export function revealStyle({ delay, duration, fromX, fromY }: RevealTiming): CSSProperties {
  const style: Record<string, string> = {};
  if (delay) style.animationDelay = `${delay}s`;
  if (duration) style['--reveal-duration'] = `${duration}s`;
  if (fromX) style['--reveal-x'] = fromX;
  if (fromY) style['--reveal-y'] = fromY;
  return style as CSSProperties;
}

interface RevealOnViewProps extends RevealTiming {
  children: ReactNode;
  className?: string;
  id?: string;
}

/**
 * A block that fades in the first time it scrolls into view (once), with CSS
 * (`.reveal-on-view` in globals.css). It renders visible on the server and is
 * hidden only after mount, and only while it is still off-screen — so the page
 * reads with JavaScript off, and nothing above the fold flashes.
 */
export function RevealOnView({ children, className = '', id, ...timing }: RevealOnViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState<boolean | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let first = true;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting);
      // On screen at mount: it is already showing, so leave it be.
      if (visible) observer.disconnect();
      if (!(first && visible)) setInView(visible);
      first = false;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      id={id}
      className={`reveal-on-view ${className}`}
      data-inview={inView === null ? undefined : String(inView)}
      style={revealStyle(timing)}
    >
      {children}
    </div>
  );
}
