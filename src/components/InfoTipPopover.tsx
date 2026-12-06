import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info, X } from 'lucide-react';

interface InfoTipPopoverProps {
  title: string;
  body: string[];
  ariaLabel: string;
  align?: 'left' | 'center';
}

export function InfoTipPopover({
  title,
  body,
  ariaLabel,
  align = 'left',
}: InfoTipPopoverProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [fixedPos, setFixedPos] = useState<{ top: number; left: number } | null>(
    null,
  );
  const popoverId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideTrigger = containerRef.current?.contains(target) ?? false;
      const insidePopover = popoverRef.current?.contains(target) ?? false;
      if (!insideTrigger && !insidePopover) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || align !== 'center') {
      setFixedPos(null);
      return undefined;
    }

    const updatePosition = () => {
      const btn = buttonRef.current;
      const pop = popoverRef.current;
      if (!btn || !pop) return;

      const margin = 16;
      const gap = 8;
      const btnRect = btn.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const idealLeft = btnRect.left + btnRect.width / 2 - popRect.width / 2;
      const clampedLeft = Math.max(
        margin,
        Math.min(idealLeft, vw - popRect.width - margin),
      );

      let top = btnRect.bottom + gap;
      if (top + popRect.height > vh - margin) {
        const aboveTop = btnRect.top - gap - popRect.height;
        if (aboveTop >= margin) {
          top = aboveTop;
        } else {
          top = Math.max(margin, vh - popRect.height - margin);
        }
      }

      setFixedPos({ top, left: clampedLeft });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, align]);

  const popoverInner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold text-white leading-snug">
          {title}
        </p>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Fechar explicação"
          className="w-5 h-5 rounded-md hover:bg-white/[0.08] text-[#A1A1AA] hover:text-white inline-flex items-center justify-center cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="space-y-1.5 text-[11px] text-[#D4D4D8] leading-relaxed">
        {body.map((paragraph, idx) => (
          <p key={idx}>{paragraph}</p>
        ))}
      </div>
    </>
  );

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={popoverId}
        title={title}
        className={`w-5 h-5 rounded-full border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
          open
            ? 'border-[var(--bs-accent)]/70 bg-[var(--bs-accent)]/20 text-white'
            : 'border-white/[0.14] bg-white/[0.04] hover:bg-white/[0.1] text-[#A1A1AA] hover:text-white'
        }`}
      >
        <Info className="w-3 h-3" />
      </button>

      {open && align === 'left' && (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={title}
          className="absolute left-0 top-full mt-2 z-40 w-72 sm:w-80 rounded-xl border border-white/[0.16] bg-[#0B090E]/98 backdrop-blur-md p-3.5 shadow-2xl space-y-2 text-left"
        >
          {popoverInner}
        </div>
      )}

      {open &&
        align === 'center' &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={title}
            style={
              fixedPos
                ? { top: `${fixedPos.top}px`, left: `${fixedPos.left}px` }
                : { top: '-9999px', left: '-9999px', visibility: 'hidden' }
            }
            className="fixed z-50 w-72 sm:w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-white/[0.16] bg-[#0B090E]/98 backdrop-blur-md p-3.5 shadow-2xl space-y-2 text-left"
          >
            {popoverInner}
          </div>,
          document.body,
        )}
    </div>
  );
}
