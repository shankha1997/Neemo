import React from 'react';
import { SupportedFramework } from '../../shared/types';

interface IconProps {
  framework: SupportedFramework;
  size?: number;
  className?: string;
}

export const FrameworkIcon: React.FC<IconProps> = ({ framework, size = 20, className = '' }) => {
  const s = size;

  switch (framework) {
    case 'react':
      return (
        <svg width={s} height={s} viewBox="-11.5 -10.23174 23 20.46348" className={className}>
          <circle cx="0" cy="0" r="2.05" fill="#61dafb" />
          <g stroke="#61dafb" strokeWidth="1" fill="none">
            <ellipse rx="11" ry="4.2" />
            <ellipse rx="11" ry="4.2" transform="rotate(60)" />
            <ellipse rx="11" ry="4.2" transform="rotate(120)" />
          </g>
        </svg>
      );

    case 'nextjs':
      return (
        <svg width={s} height={s} viewBox="0 0 180 180" fill="none" className={className}>
          <circle cx="90" cy="90" r="85" fill="#000000" stroke="#ffffff" strokeWidth="6" />
          <path d="M149.508 157.52L69.142 54H54V125.97H66.1136V69.3836L139.999 164.845C143.333 162.614 146.509 160.165 149.508 157.52Z" fill="#ffffff" />
          <rect x="115" y="54" width="12" height="42" fill="#ffffff" />
        </svg>
      );

    case 'angular':
      return (
        <svg width={s} height={s} viewBox="0 0 250 250" className={className}>
          <polygon fill="#DD0031" points="125,30 125,30 125,30 31.9,63.2 46.1,186.3 125,230 125,230 125,230 203.9,186.3 218.1,63.2" />
          <polygon fill="#C3002F" points="125,30 125,52.2 125,52.1 125,153.4 125,153.4 125,230 125,230 203.9,186.3 218.1,63.2" />
          <path fill="#FFFFFF" d="M125,52.1L66.8,182.6h21.7l11.7-29.2h49.4l11.7,29.2H183L125,52.1z M142,135.4H108l17-42.4L142,135.4z" />
        </svg>
      );

    case 'vue':
      return (
        <svg width={s} height={s} viewBox="0 0 261.76 226.69" className={className}>
          <path d="M161.096.001l-30.225 52.35L100.647.001H-.005l130.877 226.688L261.749.001z" fill="#41b883" />
          <path d="M161.096.001l-30.225 52.35L100.647.001H52.346l78.526 136.01L209.398.001z" fill="#34495e" />
        </svg>
      );

    case 'vite':
      return (
        <svg width={s} height={s} viewBox="0 0 32 32" className={className}>
          <path fill="#41D1FF" d="M29.5 5.5L16.8 30.5c-.3.6-1.3.6-1.6 0L2.5 5.5c-.4-.7.1-1.5.9-1.5h25.2c.8 0 1.3.8.9 1.5z" />
          <path fill="#FFC837" d="M19.5 2.5L11 17h5l-3 10.5L24 13h-5.5l3-10.5h-2z" />
        </svg>
      );

    case 'react-native':
    case 'ionic':
      return (
        <svg width={s} height={s} viewBox="0 0 512 512" fill="#3880ff" className={className}>
          <path d="M256 48C141.1 48 48 141.1 48 256s93.1 208 208 208 208-93.1 208-208S370.9 48 256 48zm0 374.4c-91.9 0-166.4-74.5-166.4-166.4S164.1 89.6 256 89.6 422.4 164.1 422.4 256 347.9 422.4 256 422.4z" />
          <circle cx="256" cy="256" r="80" />
        </svg>
      );

    case 'dotnet':
      return (
        <svg width={s} height={s} viewBox="0 0 128 128" className={className}>
          <path fill="#512BD4" d="M64 0C28.65 0 0 28.65 0 64s28.65 64 64 64 64-28.65 64-64S99.35 0 64 0z" />
          <text x="64" y="76" fill="#FFFFFF" fontSize="42" fontWeight="bold" textAnchor="middle" fontFamily="sans-serif">.NET</text>
        </svg>
      );

    case 'python-django':
    case 'python-flask':
    case 'python-fastapi':
      return (
        <svg width={s} height={s} viewBox="0 0 128 128" className={className}>
          <path fill="#3776AB" d="M63.5 8c-26.6 0-25 11.5-25 11.5l.03 11.9h25.4v3.6H29.1S12 33.1 12 59.8c0 26.6 15 25.7 15 25.7h8.9v-12.5s-.5-15 14.7-15h25.3s14.2.2 14.2-13.8V21.8S91.6 8 63.5 8zm-13.8 7.3c2.6 0 4.7 2.1 4.7 4.7s-2.1 4.7-4.7 4.7-4.7-2.1-4.7-4.7 2.1-4.7 4.7-4.7z" />
          <path fill="#FFD43B" d="M64.5 120c26.6 0 25-11.5 25-11.5l-.03-11.9H64.1V93h34.8s17.1 1.9 17.1-24.8c0-26.6-15-25.7-15-25.7h-8.9v12.5s.5 15-14.7 15H52.1s-14.2-.2-14.2 13.8v22.4s-1.5 13.8 26.6 13.8zm13.8-7.3c-2.6 0-4.7-2.1-4.7-4.7s2.1-4.7 4.7-4.7 4.7 2.1 4.7 4.7-2.1 4.7-4.7 4.7z" />
        </svg>
      );

    case 'java-spring':
      return (
        <svg width={s} height={s} viewBox="0 0 128 128" className={className}>
          <circle cx="64" cy="64" r="60" fill="#6DB33F" />
          <path fill="#FFFFFF" d="M64 24c-22.1 0-40 17.9-40 40 0 13.4 6.6 25.3 16.8 32.6l46.4-46.4c-2.4-15-14.4-26.2-23.2-26.2zm18.4 20.8L36 91.2C43.3 97.4 53.2 104 64 104c22.1 0 40-17.9 40-40 0-8.8-2.9-17-7.6-23.6-2.8 1.5-9.6 3.2-14 4.4z" />
        </svg>
      );

    default:
      return (
        <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="m18 16 4-4-4-4" />
          <path d="m6 8-4 4 4 4" />
          <path d="m14.5 4-5 16" />
        </svg>
      );
  }
};
