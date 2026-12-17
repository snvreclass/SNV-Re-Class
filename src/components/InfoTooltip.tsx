import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import {
  computeViewportClampedPosition,
  type FloatingAlign,
  type FloatingPlacement,
} from '../utils/viewportPosition';

interface InfoTooltipProps {
  label: string;
  title: string;
  children: React.ReactNode;
  placement?: FloatingPlacement;
  align?: FloatingAlign;
  widthClass?: string;
}

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  label,
  title,
  children,
  placement = 'bottom',
  align = 'left',
  widthClass = 'w-80',
}) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    maxHeight: number;
    ready: boolean;
  }>({ top: 0, left: 0, maxHeight: 400, ready: false });

  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 120);
  }, [clearCloseTimer]);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const tooltipEl = tooltipRef.current;
    if (!triggerEl || !tooltipEl) return;

    const anchorRect = triggerEl.getBoundingClientRect();
    const floatingRect = tooltipEl.getBoundingClientRect();
    const width = floatingRect.width || tooltipEl.offsetWidth;
    const height = tooltipEl.scrollHeight || floatingRect.height || tooltipEl.offsetHeight;

    const next = computeViewportClampedPosition({
      anchorRect,
      floatingWidth: width,
      floatingHeight: height,
      preferredPlacement: placement,
      align,
      offset: 8,
      margin: 12,
    });

    setCoords((prev) =>
      prev.top === next.top &&
      prev.left === next.left &&
      prev.maxHeight === next.maxHeight &&
      prev.ready
        ? prev
        : {
            top: next.top,
            left: next.left,
            maxHeight: next.maxHeight,
            ready: true,
          }
    );
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    let rafId: number | null = null;
    const handleReposition = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updatePosition();
      });
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const handleOutsidePointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        tooltipRef.current &&
        !tooltipRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleOutsidePointer);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && tooltipRef.current) {
      observer = new ResizeObserver(handleReposition);
      observer.observe(tooltipRef.current);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleOutsidePointer);
      observer?.disconnect();
    };
  }, [open, updatePosition]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  return (
    <span
      className="relative inline-flex items-center"
      onMouseEnter={() => {
        clearCloseTimer();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={() => {
          clearCloseTimer();
          setOpen(true);
        }}
        onBlur={scheduleClose}
        onClick={(e) => {
          e.preventDefault();
          clearCloseTimer();
          setOpen((prev) => !prev);
        }}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full text-slate-400 hover:text-[#007A33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007A33]/40 transition-colors cursor-help"
      >
        <Info className="w-3.5 h-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleClose}
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              maxHeight: `${coords.maxHeight}px`,
              visibility: coords.ready ? 'visible' : 'hidden',
            }}
            className={`fixed z-[60] ${widthClass} max-w-[calc(100vw-1.5rem)] overflow-y-auto p-3.5 rounded-lg bg-[#FEF9C3] border border-amber-300 shadow-lg text-left text-xs text-slate-800 leading-relaxed pointer-events-auto`}
          >
            <div className="font-semibold text-slate-900 mb-1.5">{title}</div>
            <div className="space-y-1.5 whitespace-normal">{children}</div>
          </div>,
          document.body
        )}
    </span>
  );
};
