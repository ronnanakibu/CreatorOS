import React from 'react';

interface BrandMarkProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export function BrandMark({ size = 28, showWordmark = true, className = '' }: BrandMarkProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id="cos-mark-bg" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#191F2B" />
            <stop offset="100%" stopColor="#0D1015" />
          </linearGradient>
          <linearGradient id="cos-mark-accent" x1="10" y1="8" x2="24" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A599FF" />
            <stop offset="100%" stopColor="#7B6BFF" />
          </linearGradient>
        </defs>
        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="8"
          fill="url(#cos-mark-bg)"
          stroke="#2E3847"
          strokeWidth="1.2"
        />
        <path
          d="M19.8 10.4A6.4 6.4 0 1 0 19.8 21.6"
          stroke="#F3F5F7"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path d="M14.75 12.65L20.75 16L14.75 19.35V12.65Z" fill="url(#cos-mark-accent)" />
        <circle cx="22.8" cy="9.2" r="1.35" fill="#C8F36A" />
      </svg>
      {showWordmark && (
        <span className="font-display font-semibold tracking-tight text-base text-[#F3F5F7]">
          Creator OS
        </span>
      )}
    </span>
  );
}
