import React from 'react';
import type { Language } from '../i18n';

export interface LanguageMeta {
  code: Language;
  nativeName: string;
  shortCode: string;
}

export const SUPPORTED_LANGUAGES: LanguageMeta[] = [
  { code: 'en', nativeName: 'English', shortCode: 'EN' },
  { code: 'de', nativeName: 'Deutsch', shortCode: 'DE' },
  { code: 'fr', nativeName: 'Français', shortCode: 'FR' },
  { code: 'it', nativeName: 'Italiano', shortCode: 'IT' },
  { code: 'es', nativeName: 'Español', shortCode: 'ES' },
  { code: 'pt', nativeName: 'Português', shortCode: 'PT' },
];

export const FlagIcon: React.FC<{ lang: Language; className?: string }> = ({
  lang,
  className = 'w-5 h-3.5 rounded-[2px] shrink-0 block',
}) => {
  switch (lang) {
    case 'en':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="60" height="40" fill="#012169" />
          <path d="M0,0 L60,40 M60,0 L0,40" stroke="#FFFFFF" strokeWidth="8" />
          <path d="M0,0 L60,40 M60,0 L0,40" stroke="#C8102E" strokeWidth="4" />
          <path d="M30,0 V40 M0,20 H60" stroke="#FFFFFF" strokeWidth="12" />
          <path d="M30,0 V40 M0,20 H60" stroke="#C8102E" strokeWidth="7" />
        </svg>
      );
    case 'de':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="60" height="13.34" y="0" fill="#111111" />
          <rect width="60" height="13.34" y="13.33" fill="#DD0000" />
          <rect width="60" height="13.34" y="26.66" fill="#FFCE00" />
        </svg>
      );
    case 'fr':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="20" height="40" x="0" fill="#002395" />
          <rect width="20" height="40" x="20" fill="#FFFFFF" />
          <rect width="20" height="40" x="40" fill="#ED2939" />
        </svg>
      );
    case 'it':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="20" height="40" x="0" fill="#009246" />
          <rect width="20" height="40" x="20" fill="#FFFFFF" />
          <rect width="20" height="40" x="40" fill="#CE2B37" />
        </svg>
      );
    case 'es':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="60" height="10" y="0" fill="#AA151B" />
          <rect width="60" height="20" y="10" fill="#F1BF00" />
          <rect width="60" height="10" y="30" fill="#AA151B" />
        </svg>
      );
    case 'pt':
      return (
        <svg viewBox="0 0 60 40" className={className} aria-hidden="true">
          <rect width="24" height="40" x="0" fill="#006600" />
          <rect width="36" height="40" x="24" fill="#FF0000" />
          <circle cx="24" cy="20" r="7.5" fill="#FFCC00" />
          <circle cx="24" cy="20" r="4.8" fill="#DA291C" />
          <rect x="21.8" y="17.4" width="4.4" height="5.2" rx="1" fill="#FFFFFF" />
        </svg>
      );
  }
};
