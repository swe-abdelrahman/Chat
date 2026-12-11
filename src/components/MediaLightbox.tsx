import { AnimatePresence, motion } from 'motion/react';
import { Download, EyeOff, X } from 'lucide-react';

export interface ActiveLightboxMedia {
  url: string;
  kind: 'image' | 'video';
  isViewOnce: boolean;
  senderName?: string;
}

interface MediaLightboxProps {
  media: ActiveLightboxMedia | null;
  onClose: () => void;
}

export function MediaLightbox({ media, onClose }: MediaLightboxProps) {
  return (
    <AnimatePresence>
      {media && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[95] flex flex-col bg-black/95 text-white"
        >
          <div className="flex h-14 shrink-0 items-center justify-between px-4">
            <div className="flex items-center gap-2 text-sm">
              {media.isViewOnce ? (
                <>
                  <EyeOff className="h-4 w-4 text-amber-400" />
                  <span className="font-medium">View Once</span>
                  <span className="text-white/50">·</span>
                  <span className="text-xs text-white/70">Unavailable after closing</span>
                </>
              ) : (
                <span className="font-medium">{media.senderName || 'Media'}</span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!media.isViewOnce && (
                <a
                  href={media.url}
                  download
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
                  aria-label="Download media"
                >
                  <Download className="h-4 w-4" />
                </a>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close viewer"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div
            className="flex flex-1 items-center justify-center overflow-hidden p-4 select-none"
            onContextMenu={media.isViewOnce ? (e) => e.preventDefault() : undefined}
          >
            {media.kind === 'image' ? (
              <img
                src={media.url}
                alt={media.isViewOnce ? 'View Once photo' : 'Shared photo'}
                draggable={!media.isViewOnce}
                className="max-h-full max-w-full rounded-xl object-contain"
              />
            ) : (
              <video
                src={media.url}
                controls
                autoPlay
                controlsList={media.isViewOnce ? 'nodownload' : undefined}
                disablePictureInPicture={media.isViewOnce}
                className="max-h-full max-w-full rounded-xl"
              />
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
