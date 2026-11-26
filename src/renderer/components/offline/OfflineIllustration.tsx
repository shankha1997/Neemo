import React from 'react';

/**
 * Neemo the husky pup next to an unplugged cable, wondering where the internet
 * went. Inline SVG; every moving part is a class animated in app.css (section
 * "Offline"): the head tilts, the eyes blink, the tail wags, the plug sparks
 * and the Wi-Fi arcs in the thought bubble keep searching.
 */
export const OfflineIllustration: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg className={`offline-art ${className}`} viewBox="0 0 240 200" role="img" aria-label="A husky pup beside an unplugged cable">
    {/* backdrop */}
    <circle className="offline-art__halo" cx="120" cy="104" r="82" />
    <g className="offline-art__specks">
      <circle cx="52" cy="50" r="2.6" />
      <circle cx="34" cy="112" r="1.8" />
      <circle cx="212" cy="122" r="2.2" />
      <path d="M40 74v9M35.500 78.500h9" />
      <path d="M204 152v7M200.500 155.500h7" />
    </g>
    <ellipse className="offline-art__shadow" cx="120" cy="178" rx="66" ry="6.500" />

    {/* thought bubble: Wi-Fi, struck through */}
    <g className="offline-art__bubble">
      <circle className="offline-art__bubble-dot" cx="166" cy="68" r="2.400" />
      <circle className="offline-art__bubble-dot" cx="173" cy="60" r="3.400" />
      <circle className="offline-art__bubble-body" cx="197" cy="41" r="20" />
      <circle className="offline-art__wifi-dot" cx="197" cy="48" r="2.200" />
      <path className="offline-art__arc offline-art__arc--1" d="M192.400 43.400a6.500 6.500 0 0 1 9.200 0" />
      <path className="offline-art__arc offline-art__arc--2" d="M188.900 39.900a11.500 11.500 0 0 1 16.200 0" />
      <path className="offline-art__arc offline-art__arc--3" d="M185.300 36.300a16.500 16.500 0 0 1 23.400 0" />
      <path className="offline-art__slash" d="M187.500 31.500l19 19" />
    </g>

    {/* tail */}
    <g className="offline-art__tail">
      <path className="offline-art__fur-stroke" d="M148 165c22 2 35-11 31-29" strokeWidth="13" />
      <path className="offline-art__white-stroke" d="M179.800 140.500c.300-1.500 0-3-.800-4.500" strokeWidth="13" />
    </g>

    {/* body, sitting */}
    <ellipse className="offline-art__fur-dark" cx="92" cy="172" rx="13" ry="7" />
    <ellipse className="offline-art__fur-dark" cx="148" cy="172" rx="13" ry="7" />
    <path className="offline-art__fur" d="M90 175c-5-26 5-55 30-55s35 29 30 55z" />
    <path className="offline-art__white" d="M120 128c-13 0-17 19-15 47h30c2-28-2-47-15-47z" />
    <rect className="offline-art__white offline-art__leg" x="107" y="150" width="11.500" height="27" rx="5.750" />
    <rect className="offline-art__white offline-art__leg" x="121.500" y="150" width="11.500" height="27" rx="5.750" />

    {/* collar + tag */}
    <path className="offline-art__collar" d="M100 123.500q20 11.500 40 0" />
    <circle className="offline-art__tag" cx="120" cy="133.500" r="4.200" />

    {/* head */}
    <g className="offline-art__head">
      <path className="offline-art__fur-dark offline-art__ear" d="M93 78l-7-39 27 23z" />
      <path className="offline-art__fur-dark offline-art__ear" d="M147 78l7-39-27 23z" />
      <path className="offline-art__ear-inner" d="M96 70l-3.500-20 13.500 12z" />
      <path className="offline-art__ear-inner" d="M144 70l3.500-20-13.500 12z" />
      {/* cheeks with fluff, the dark cap, then the white mask whose notch leaves a husky's widow's peak */}
      <path
        className="offline-art__fur"
        d="M82 91c0-20 17-31 38-31s38 11 38 31c0 5-1 10-3 14l7 5-9.500 1 2 7-10.500-2c-7 6-15 9-24 9s-17-3-24-9l-10.500 2 2-7-9.500-1 7-5c-2-4-3-9-3-14z"
      />
      <path className="offline-art__fur-dark" d="M82.300 88c1.700-18 17.700-28 37.700-28s36 10 37.700 28z" />
      <path className="offline-art__white" d="M120 86c-4-11-20-12-25-1-6 15 6 37 25 37s31-22 25-37c-5-11-21-10-25 1z" />

      <path className="offline-art__brow" d="M99.500 85.500l8.500-3M140.500 85.500l-8.500-3" />
      <g className="offline-art__eye">
        <circle className="offline-art__eye-rim" cx="106" cy="95" r="5.600" />
        <circle className="offline-art__iris" cx="106" cy="95" r="4" />
        <circle className="offline-art__eye-rim" cx="106" cy="95" r="2.100" />
        <circle className="offline-art__glint" cx="104.300" cy="93.200" r="1.300" />
      </g>
      <g className="offline-art__eye">
        <circle className="offline-art__eye-rim" cx="134" cy="95" r="5.600" />
        <circle className="offline-art__iris" cx="134" cy="95" r="4" />
        <circle className="offline-art__eye-rim" cx="134" cy="95" r="2.100" />
        <circle className="offline-art__glint" cx="132.300" cy="93.200" r="1.300" />
      </g>

      <path className="offline-art__tongue" d="M116.400 114.200q3.600 1.800 7.200 0v3.600a3.600 3.600 0 0 1-7.200 0z" />
      <path className="offline-art__nose" d="M113.500 103.500q6.500-3.200 13 0-1.800 6.300-6.500 6.800-4.700-.500-6.500-6.800z" />
      <path className="offline-art__mouth" d="M120 110.300v2.200M120 112.500q-4.200 4.600-8.800 1.400M120 112.500q4.200 4.600 8.800 1.400" />
    </g>

    {/* the unplugged cable */}
    <path className="offline-art__cable" d="M12 191c26 0 38-7 62-4h16" />
    <rect className="offline-art__plug" x="88" y="181" width="14" height="12" rx="3.500" />
    <path className="offline-art__cable" d="M228 191c-26 0-38-7-62-4h-16" />
    <rect className="offline-art__plug" x="140" y="181" width="14" height="12" rx="3.500" />
    <path className="offline-art__prongs" d="M140 184.500h-6.500M140 189.500h-6.500" />
    <g className="offline-art__sparks">
      <path className="offline-art__spark offline-art__spark--1" d="M117.500 177l-3 5h5l-3 5" />
      <path className="offline-art__spark offline-art__spark--2" d="M108 178.500l2.500 3M127 196.500l-2.500-3M109 196l2.500-2.500" />
    </g>
  </svg>
);
