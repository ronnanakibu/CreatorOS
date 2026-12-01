import React from 'react';

interface BrandMarkProps {
  size?: number;
  showWordmark?: boolean;
  variant?: 'on-dark' | 'on-light';
  className?: string;
}

export function BrandMark({
  size = 24,
  showWordmark = true,
  variant = 'on-dark',
  className = '',
}: BrandMarkProps) {
  const wordmarkColor = variant === 'on-dark' ? 'text-white' : 'text-[#111A24]';

  return (
    <span className={`inline-flex items-center gap-2 select-none ${className}`}>
      {size > 0 && (
        <svg
          width={size}
          height={size}
          viewBox="0 0 32 32"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          className="shrink-0"
        >
          <rect
            x="1"
            y="1"
            width="30"
            height="30"
            rx="7"
            fill={variant === 'on-dark' ? '#1B2736' : '#111A24'}
            stroke={variant === 'on-dark' ? '#334155' : '#111A24'}
            strokeWidth="1.2"
          />
          <path
            d="M19.5 10.6A6.1 6.1 0 1 0 19.5 21.4"
            stroke="#F8FAFC"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path d="M15 12.8L20.8 16L15 19.2V12.8Z" fill="#2454D8" />
          <circle cx="22.6" cy="9.4" r="1.4" fill="#F2B729" />
        </svg>
      )}
      {showWordmark && (
        <span className={`font-display font-bold tracking-tight text-base ${wordmarkColor}`}>
          CreatorOS
        </span>
      )}
    </span>
  );
}
