import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PresenceStatus, VisiblePresenceStatus } from '../shared/types';

export function getPresenceMeta(status: PresenceStatus | VisiblePresenceStatus): {
  label: string;
  dotColor: string;
  textColor: string;
  ringColor: string;
  isHollow?: boolean;
} {
  switch (status) {
    case 'online':
      return {
        label: 'Online',
        dotColor: '#22C55E',
        textColor: '#86EFAC',
        ringColor: 'rgba(34, 197, 94, 0.35)',
      };
    case 'away':
      return {
        label: 'Ausente',
        dotColor: '#F59E0B',
        textColor: '#FCD34D',
        ringColor: 'rgba(245, 158, 11, 0.35)',
      };
    case 'busy':
      return {
        label: 'Ocupado',
        dotColor: '#EF4444',
        textColor: '#FCA5A5',
        ringColor: 'rgba(239, 68, 68, 0.35)',
      };
    case 'invisible':
      return {
        label: 'Invisível',
        dotColor: '#71717A',
        textColor: '#A1A1AA',
        ringColor: 'rgba(113, 113, 122, 0.45)',
        isHollow: true,
      };
    case 'offline':
    default:
      return {
        label: 'Offline',
        dotColor: '#71717A',
        textColor: '#A1A1AA',
        ringColor: 'rgba(113, 113, 122, 0.3)',
      };
  }
}

interface PresenceBadgeProps {
  status: PresenceStatus | VisiblePresenceStatus;
  showLabel?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export function PresenceBadge({
  status,
  showLabel = true,
  size = 'sm',
  className = '',
}: PresenceBadgeProps) {
  const meta = getPresenceMeta(status);
  const dotDim = size === 'md' ? 'w-2.5 h-2.5' : 'w-2 h-2';

  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap ${className}`}
      title={meta.label}
    >
      <span
        aria-hidden="true"
        className={`${dotDim} rounded-full shrink-0 inline-block`}
        style={
          meta.isHollow
            ? {
                border: `2px solid ${meta.dotColor}`,
                backgroundColor: 'transparent',
              }
            : {
                backgroundColor: meta.dotColor,
                boxShadow:
                  status === 'online' || status === 'away' || status === 'busy'
                    ? `0 0 8px ${meta.ringColor}`
                    : undefined,
              }
        }
      />
      {showLabel && (
        <span
          className={`${size === 'md' ? 'text-xs' : 'text-[11px]'} font-medium`}
          style={{ color: meta.textColor }}
        >
          {meta.label}
        </span>
      )}
    </span>
  );
}

interface PresenceStatusSelectorProps {
  status: PresenceStatus;
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: PresenceStatus) => void;
}

const SELECTABLE_STATUSES: {
  value: PresenceStatus;
  label: string;
  hint: string;
}[] = [
  { value: 'online', label: 'Online', hint: 'Visível como ativo agora' },
  { value: 'away', label: 'Ausente', hint: 'Temporariamente ausente' },
  { value: 'busy', label: 'Ocupado', hint: 'Em jogo ou transmissão' },
  {
    value: 'invisible',
    label: 'Invisível',
    hint: 'Aparece como Offline para todos',
  },
];

export function PresenceStatusSelector({
  status,
  disabled = false,
  compact = false,
  onChange,
}: PresenceStatusSelectorProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const currentMeta = getPresenceMeta(status);

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`inline-flex items-center justify-between gap-2 rounded-xl border border-white/[0.12] bg-[#0B0C10]/90 hover:bg-white/[0.06] text-left transition-colors cursor-pointer disabled:opacity-50 ${
          compact
            ? 'min-w-[104px] px-2.5 py-1 text-[11px]'
            : 'min-w-[116px] px-3 py-1.5 text-xs'
        }`}
      >
        <PresenceBadge status={status} size={compact ? 'sm' : 'md'} />
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#A1A1AA] transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Selecionar status de presença"
          className={`absolute left-0 right-auto bottom-full mb-1.5 z-50 max-w-[calc(100vw-2rem)] rounded-xl border border-white/[0.14] bg-[#0D0B10]/98 backdrop-blur-md p-1.5 shadow-2xl space-y-0.5 ${
            compact ? 'w-52' : 'w-56'
          }`}
        >
          <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#71717A]">
            Status de presença
          </p>
          {SELECTABLE_STATUSES.map((opt) => {
            const selected = status === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== status) {
                    onChange(opt.value);
                  }
                }}
                className={`w-full rounded-lg px-2.5 py-2 text-left flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                  selected
                    ? 'bg-white/[0.08] text-white'
                    : 'hover:bg-white/[0.05] text-[#D4D4D8]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <PresenceBadge status={opt.value} />
                  </div>
                  <span className="block text-[10px] text-[#71717A] mt-0.5 leading-tight">
                    {opt.hint}
                  </span>
                </div>
                {selected && (
                  <Check
                    className="w-3.5 h-3.5 shrink-0 mt-0.5"
                    style={{ color: currentMeta.dotColor }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
