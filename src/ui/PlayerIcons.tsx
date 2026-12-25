import type { IconProps } from "./Icons.tsx";

function PlayerSvg({ size = 20, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const PauseIcon = ({ size = 20, ...props }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    {...props}
  >
    <rect x="6" y="4" width="4.5" height="16" rx="1.2" />
    <rect x="13.5" y="4" width="4.5" height="16" rx="1.2" />
  </svg>
);

export const SkipBack10Icon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
    <path d="M10 10.5v5M14.2 10.5c-.9 0-1.5.8-1.5 2.5s.6 2.5 1.5 2.5 1.5-.8 1.5-2.5-.6-2.5-1.5-2.5z" />
  </PlayerSvg>
);

export const SkipForward10Icon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M10 10.5v5M14.2 10.5c-.9 0-1.5.8-1.5 2.5s.6 2.5 1.5 2.5 1.5-.8 1.5-2.5-.6-2.5-1.5-2.5z" />
  </PlayerSvg>
);

export const SkipForwardIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <polygon points="5 4 15 12 5 20 5 4" fill="currentColor" stroke="none" />
    <line x1="19" y1="5" x2="19" y2="19" />
  </PlayerSvg>
);

export const Volume2Icon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </PlayerSvg>
);

export const Volume1Icon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
  </PlayerSvg>
);

export const VolumeXIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <line x1="22" y1="9" x2="16" y2="15" />
    <line x1="16" y1="9" x2="22" y2="15" />
  </PlayerSvg>
);

export const SubtitlesIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="M6 12h4M14 12h4M6 16h7M16 16h2" />
  </PlayerSvg>
);

export const UsersIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </PlayerSvg>
);

export const PipIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none" />
  </PlayerSvg>
);

export const MaximizeIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M8 3H5a2 2 0 0 0-2 2v3" />
    <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
    <path d="M3 16v3a2 2 0 0 0 2 2h3" />
    <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
  </PlayerSvg>
);

export const MinimizeIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M8 3v3a2 2 0 0 1-2 2H3" />
    <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
    <path d="M3 16h3a2 2 0 0 1 2 2v3" />
    <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
  </PlayerSvg>
);

export const ActivityIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
  </PlayerSvg>
);

export const CopyIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <rect x="9" y="9" width="13" height="13" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </PlayerSvg>
);

export const MinusIcon = (p: IconProps) => (
  <PlayerSvg {...p}>
    <path d="M5 12h14" />
  </PlayerSvg>
);

export const RewindChevronsIcon = (p: IconProps) => (
  <PlayerSvg strokeWidth={2} {...p}>
    <path d="m11 17-5-5 5-5" />
    <path d="m18 17-5-5 5-5" />
  </PlayerSvg>
);

export const FastForwardChevronsIcon = (p: IconProps) => (
  <PlayerSvg strokeWidth={2} {...p}>
    <path d="m6 17 5-5-5-5" />
    <path d="m13 17 5-5-5-5" />
  </PlayerSvg>
);
