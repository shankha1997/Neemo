import React from 'react';
import neemoImg from './neemo.png';

export const LogoMark: React.FC<{ size?: number; className?: string }> = ({ size = 30, className = 'brand-mark' }) => (
  <img src={neemoImg} alt="Neemo" width={size} height={size} className={className} draggable={false} />
);

export const Logo: React.FC<{ size?: number; showText?: boolean }> = ({ size = 30, showText = true }) => (
  <span className="row" style={{ gap: 10 }}>
    <LogoMark size={size} />
    {showText && <span className="brand-name">Neemo</span>}
  </span>
);
