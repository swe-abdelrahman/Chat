import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchAvatarDataUrl } from '../lib/api';

interface AvatarProps {
  src?: string | null;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  isOnline?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-base',
  xl: 'w-20 h-20 text-xl',
};

const TONES = [
  'bg-blue-600/15 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  'bg-slate-900/10 text-slate-800 dark:bg-slate-700/50 dark:text-slate-200',
  'bg-indigo-600/15 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
  'bg-sky-600/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase() || '?';
}

function getToneIndex(name: string): number {
  let sum = 0;
  for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
  return sum % TONES.length;
}

export function Avatar({ src, name, size = 'md', isOnline }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  const isFirestoreAvatar = Boolean(src && src.startsWith('fb-avatar://'));
  const avatarUid = isFirestoreAvatar && src ? src.slice('fb-avatar://'.length).split('?')[0] : '';

  const { data: resolvedDataUrl } = useQuery({
    queryKey: ['fb-avatar', src],
    queryFn: () => fetchAvatarDataUrl(avatarUid),
    enabled: Boolean(isFirestoreAvatar && avatarUid),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  useEffect(() => {
    setFailed(false);
  }, [src, resolvedDataUrl]);

  const effectiveSrc = isFirestoreAvatar ? resolvedDataUrl : src;
  const sizeCls = SIZE_CLASSES[size];
  const toneCls = TONES[getToneIndex(name)];

  return (
    <div className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${sizeCls}`}>
      {effectiveSrc && !failed ? (
        <img
          src={effectiveSrc}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full rounded-full object-cover ring-1 ring-black/5 dark:ring-white/10"
        />
      ) : (
        <span
          className={`flex h-full w-full items-center justify-center rounded-full font-display font-semibold tracking-tight ring-1 ring-black/5 dark:ring-white/10 ${toneCls}`}
        >
          {getInitials(name)}
        </span>
      )}
      {isOnline && (
        <span
          aria-label="Online"
          className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#121721]"
        />
      )}
    </div>
  );
}
