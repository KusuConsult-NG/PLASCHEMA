'use client';

import React from 'react';

interface PlaschemaLogoProps {
  /** Custom override URL from organization settings, if configured. */
  src?: string | null;
  /** Size preset matching sidebar, headers, cards, and auth screens. */
  size?: 'sm' | 'md' | 'lg';
  /** Use 'crest' on dark teal headers/cards so the dark Plateau silhouette pops cleanly. */
  surface?: 'crest' | 'plain';
  className?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', { box: string; img: string }> = {
  sm: { box: 'w-9 h-9 rounded-xl p-1', img: 'w-7 h-7' },
  md: { box: 'w-10 h-10 rounded-xl p-1', img: 'w-8 h-8' },
  lg: { box: 'w-12 h-12 rounded-2xl p-1.5', img: 'w-9 h-9' },
};

export function PlaschemaLogo({
  src,
  size = 'md',
  surface = 'crest',
  className = '',
}: PlaschemaLogoProps) {
  const { box, img } = SIZE_CLASSES[size];
  const bg =
    surface === 'crest'
      ? 'bg-white/95 ring-1 ring-white/25 shadow-sm'
      : 'bg-paper-50 dark:bg-white/95 ring-1 ring-paper-300 dark:ring-white/20';

  return (
    <div className={`${box} ${bg} flex items-center justify-center shrink-0 overflow-hidden ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src || '/plaschema-logo.png'}
        alt="PLASCHEMA"
        className={`${img} object-contain`}
      />
    </div>
  );
}
