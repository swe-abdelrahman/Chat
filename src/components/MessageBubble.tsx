import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { Check, CheckCheck, Eye, EyeOff, Film, Flag, Image as ImageIcon, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { formatUserError, inboxApi } from '../lib/api';
import type { MessageItem } from '../types/inbox';
import type { ActiveLightboxMedia } from './MediaLightbox';

interface MessageBubbleProps {
  message: MessageItem;
  isMine: boolean;
  peerName: string;
  onOpenMedia: (media: ActiveLightboxMedia) => void;
  onUnsend: (messageId: string) => void;
  onReport: (messageId: string) => void;
}

function formatMessageTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function MessageBubble({
  message,
  isMine,
  peerName,
  onOpenMedia,
  onUnsend,
  onReport,
}: MessageBubbleProps) {
  const [consuming, setConsuming] = useState(false);
  const [consumeError, setConsumeError] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);

  const mediaId = message.media?.id || '';
  const shouldSignStandardMedia = Boolean(mediaId && !message.isViewOnce);

  const { data: signedData, isLoading: signingMedia, refetch: retrySign } = useQuery({
    queryKey: ['signed-media', mediaId],
    queryFn: () => inboxApi.getSignedMediaUrl(mediaId),
    enabled: shouldSignStandardMedia,
    staleTime: 10 * 60_000,
    gcTime: 15 * 60_000,
    retry: 1,
  });

  const handleOpenViewOnce = async () => {
    if (isMine || message.viewOnce?.status !== 'unopened' || consuming) return;
    setConsuming(true);
    setConsumeError(null);
    try {
      const res = await inboxApi.consumeViewOnce(message.conversationId, message.id);
      onOpenMedia({
        url: res.signedUrl,
        kind: res.mediaKind,
        isViewOnce: true,
        senderName: peerName,
      });
    } catch (err) {
      setConsumeError(formatUserError(err, 'Unable to open View Once media'));
    } finally {
      setConsuming(false);
    }
  };

  const renderViewOnceContent = () => {
    const status = message.viewOnce?.status || 'unopened';
    const isVideo = message.media?.mediaKind === 'video';

    if (status === 'opened') {
      return (
        <div className="flex items-center gap-2.5 py-0.5 text-sm">
          <EyeOff className="h-4 w-4 shrink-0 opacity-75" />
          <span className="font-medium">Opened</span>
          <span className="text-xs opacity-70">· {isVideo ? 'Video' : 'Photo'}</span>
        </div>
      );
    }

    if (status === 'expired') {
      return (
        <div className="flex items-center gap-2.5 py-0.5 text-sm opacity-75">
          <EyeOff className="h-4 w-4 shrink-0" />
          <span>Expired {isVideo ? 'video' : 'photo'}</span>
        </div>
      );
    }

    if (isMine) {
      return (
        <div className="flex items-center gap-2.5 py-0.5 text-sm">
          <span className="flex h-6 w-6 items-center justify-center rounded-full border border-current text-[11px] font-bold">
            1
          </span>
          <span className="font-medium">View once {isVideo ? 'video' : 'photo'}</span>
        </div>
      );
    }

    return (
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={handleOpenViewOnce}
          disabled={consuming}
          className="flex min-h-[40px] items-center gap-2.5 text-left text-sm font-medium transition-opacity hover:opacity-85 disabled:opacity-50"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-blue-600 text-xs font-bold text-blue-600 dark:border-blue-400 dark:text-blue-400">
            {consuming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '1'}
          </span>
          <span>Tap to view {isVideo ? 'video' : 'photo'}</span>
          <Eye className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
        </button>
        {consumeError && <p className="text-xs text-red-500">{consumeError}</p>}
      </div>
    );
  };

  const renderStandardMedia = () => {
    if (!message.media) return null;
    if (signingMedia) {
      return (
        <div className="flex h-48 w-60 items-center justify-center rounded-2xl bg-black/10 dark:bg-white/5">
          <Loader2 className="h-5 w-5 animate-spin opacity-60" />
        </div>
      );
    }
    if (!signedData?.signedUrl) {
      return (
        <button
          type="button"
          onClick={() => retrySign()}
          className="flex h-32 w-56 flex-col items-center justify-center gap-2 rounded-2xl border border-current/20 text-xs"
        >
          <RotateCcw className="h-4 w-4" />
          <span>Retry loading media</span>
        </button>
      );
    }

    if (message.media.mediaKind === 'image') {
      return (
        <button
          type="button"
          onClick={() =>
            onOpenMedia({
              url: signedData.signedUrl,
              kind: 'image',
              isViewOnce: false,
              senderName: isMine ? 'You' : peerName,
            })
          }
          className="block overflow-hidden rounded-2xl focus-visible:outline-2 focus-visible:outline-blue-500"
        >
          <img
            src={signedData.signedUrl}
            alt="Shared photo"
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-h-72 w-full max-w-[280px] object-cover transition-transform duration-200 hover:scale-[1.02]"
          />
        </button>
      );
    }

    return (
      <div className="overflow-hidden rounded-2xl bg-black">
        <video
          src={signedData.signedUrl}
          controls
          preload="metadata"
          className="max-h-72 w-full max-w-[290px]"
        />
        <button
          type="button"
          onClick={() =>
            onOpenMedia({
              url: signedData.signedUrl,
              kind: 'video',
              isViewOnce: false,
              senderName: isMine ? 'You' : peerName,
            })
          }
          className="flex w-full items-center justify-center gap-1.5 bg-black/80 py-1.5 text-xs text-white/80 hover:text-white"
        >
          <Film className="h-3.5 w-3.5" />
          <span>Open full screen</span>
        </button>
      </div>
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14 }}
      className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
      onMouseLeave={() => setActionsOpen(false)}
    >
      <div className={`flex max-w-[84%] items-end gap-1.5 sm:max-w-[70%] ${isMine ? 'flex-row-reverse' : 'flex-row'}`}>
        <div
          onClick={() => setActionsOpen((v) => !v)}
          className={`relative rounded-3xl px-4 py-2.5 text-[15px] leading-relaxed ${
            message.media && !message.isViewOnce && !message.body ? 'p-1.5' : ''
          } ${
            isMine
              ? 'rounded-br-lg bg-blue-600 text-white dark:bg-blue-500'
              : 'rounded-bl-lg bg-slate-100 text-slate-900 dark:bg-[#1A2230] dark:text-slate-100'
          }`}
        >
          {message.isViewOnce ? renderViewOnceContent() : renderStandardMedia()}

          {message.body && (
            <p className={`${message.media && !message.isViewOnce ? 'mt-2 px-2 pb-1' : ''} whitespace-pre-wrap break-words`}>
              {message.body}
            </p>
          )}
        </div>

        {/* Message contextual actions (Unsend for sender / Report for receiver) */}
        <div
          className={`flex items-center gap-1 transition-opacity ${
            actionsOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          }`}
        >
          {isMine ? (
            <button
              type="button"
              onClick={() => onUnsend(message.id)}
              title="Unsend message"
              aria-label="Unsend message"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onReport(message.id)}
              title="Report message"
              aria-label="Report message"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-amber-600 dark:hover:bg-slate-800"
            >
              <Flag className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Unboxed Timestamp & Receipt Indicator */}
      <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-400 dark:text-slate-500">
        <span className="tabular-nums">{formatMessageTime(message.createdAt)}</span>
        {message.isViewOnce && (
          <>
            <span aria-hidden="true">·</span>
            <span>{message.media?.mediaKind === 'video' ? <Film className="inline h-3 w-3" /> : <ImageIcon className="inline h-3 w-3" />}</span>
          </>
        )}
        {isMine && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-0.5">
              {message.receiptStatus === 'read' ? (
                <>
                  <CheckCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span className="text-blue-600 dark:text-blue-400">Seen</span>
                </>
              ) : message.receiptStatus === 'delivered' ? (
                <>
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Delivered</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Sent</span>
                </>
              )}
            </span>
          </>
        )}
      </div>
    </motion.div>
  );
}
