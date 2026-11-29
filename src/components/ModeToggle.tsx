import { Lock } from 'lucide-react';
import { Link } from 'react-router-dom';

interface DualModeSwitchProps {
  label: string;
  manualLabel: string;
  futureLabel: string;
  futureDisabledReason: string;
  activeValue: 'MANUAL' | 'FUTURE';
  futureAvailable?: boolean;
  onSelect?: (mode: 'MANUAL' | 'FUTURE') => void;
  showConfigureLink?: boolean;
}

export function DualModeSwitch({
  label,
  manualLabel,
  futureLabel,
  futureDisabledReason,
  activeValue,
  futureAvailable = false,
  onSelect,
  showConfigureLink = true,
}: DualModeSwitchProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#A0AAB7]">{label}</span>
        {!futureAvailable && showConfigureLink && (
          <Link
            to="/settings"
            className="text-xs text-[#8B7CFF] hover:text-[#A598FF] underline underline-offset-2"
          >
            Prerequisites
          </Link>
        )}
      </div>

      <div
        role="group"
        aria-label={label}
        className="inline-flex flex-wrap items-center p-1 rounded-lg bg-[#0D1015] border border-[#2A3340] gap-1 max-w-full"
      >
        <button
          type="button"
          onClick={() => onSelect?.('MANUAL')}
          aria-pressed={activeValue === 'MANUAL'}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
            activeValue === 'MANUAL'
              ? 'bg-[#1B222D] text-[#F3F5F7] border border-[#384354]'
              : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
          }`}
        >
          {manualLabel}
        </button>

        <button
          type="button"
          disabled={!futureAvailable}
          title={futureDisabledReason}
          onClick={() => futureAvailable && onSelect?.('FUTURE')}
          aria-pressed={activeValue === 'FUTURE'}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
            futureAvailable
              ? activeValue === 'FUTURE'
                ? 'bg-[#8B7CFF] text-[#0D1015]'
                : 'text-[#A0AAB7] hover:text-[#F3F5F7]'
              : 'text-[#707C8C] cursor-not-allowed opacity-80'
          }`}
        >
          {!futureAvailable && <Lock className="w-3 h-3 shrink-0" />}
          <span>{futureLabel}</span>
          {!futureAvailable && <span className="text-[11px] text-[#707C8C]">· Not configured</span>}
        </button>
      </div>
    </div>
  );
}
