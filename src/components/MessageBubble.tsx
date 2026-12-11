import { useRef, useState, type TouchEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import {
  Check,
  CheckCheck,
  Eye,
  EyeOff,
  Film,
  Flag,
  Image as ImageIcon,
  Loader2,
  Reply,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { formatUserError, inboxApi } from '../lib/api';
import type { MessageItem } from '../types/inbox';
import type { ActiveLightboxMedia } from './MediaLightbox';

interface MessageBubbleProps {
  message: MessageItem;
  isMine: boolean;
  isGroup?: boolean;
  senderDisplayName?: string;
  peerName: string;
  highlighted?: boolean;
  onOpenMedia: (media: ActiveLightboxMedia) => void;
  onReply: (message: MessageItem) => void;
  onJumpToMessage?: (messageId: string) => void;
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
  isGroup = false,
  senderDisplayName,
  peerName,
  highlighted = false,
  onOpenMedia,
  onReply,
  onJumpToMessage,
  onUnsend,
  onReport,
}: MessageBubbleProps) {
  const [consuming, setConsuming] = useState(false);
  const [consumeError, setConsumeError] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const swipeAxisRef = useRef<'none' | 'horizontal' | 'vertical'>('none');
  const longPressTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const swipeTriggeredRef = useRef(false);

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

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
    swipeAxisRef.current = 'none';
    longPressedRef.current = false;
    swipeTriggeredRef.current = false;

    clearLongPressTimer();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressedRef.current = true;
      setActionsOpen(true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(15);
      }
    }, 450);
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;

    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      clearLongPressTimer();
    }

    if (swipeAxisRef.current === 'none') {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        swipeAxisRef.current = 'horizontal';
      } else if (Math.abs(dy) > 10) {
        swipeAxisRef.current = 'vertical';
        return;
      }
    }

    if (swipeAxisRef.current !== 'horizontal') return;

    // Allow swiping inward (right for left-aligned, left or right for right-aligned)
    let clamped = 0;
    if (isMine) {
      if (dx < 0) clamped = Math.max(-72, dx * 0.78);
      else if (dx > 0) clamped = Math.min(72, dx * 0.78);
    } else {
      clamped = Math.max(0, Math.min(72, dx * 0.78));
    }

    setSwipeOffset(clamped);
    if (Math.abs(clamped) >= 48 && !swipeTriggeredRef.current) {
      swipeTriggeredRef.current = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(12);
      }
    }
  };

  const handleTouchEnd = () => {
    clearLongPressTimer();
    if (Math.abs(swipeOffset) >= 48) {
      onReply(message);
    }
    touchStartRef.current = null;
    swipeAxisRef.current = 'none';
    setSwipeOffset(0);
  };

  const handleBubbleClick = () => {
    if (longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    setActionsOpen((v) => !v);
  };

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
        senderName: isGroup ? senderDisplayName || peerName : peerName,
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
          onClick={(e) => {
            e.stopPropagation();
            void handleOpenViewOnce();
          }}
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
          onClick={(e) => {
            e.stopPropagation();
            void retrySign();
          }}
          className="flex h-32 w-56 flex-col items-center justify-center gap-2 rounded-2xl border border-current/20 text-xs"
        >
          <RotateCcw className="h-4 w-4" />
          <span>Retry loading media</span>
        </button>
      );
    }

    const mediaSenderLabel = isMine ? 'You' : isGroup ? senderDisplayName || peerName : peerName;

    if (message.media.mediaKind === 'image') {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenMedia({
              url: signedData.signedUrl,
              kind: 'image',
              isViewOnce: false,
              senderName: mediaSenderLabel,
            });
          }}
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
      <div className="overflow-hidden rounded-2xl bg-black" onClick={(e) => e.stopPropagation()}>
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
              senderName: mediaSenderLabel,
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

  const swipeProgress = Math.min(1, Math.abs(swipeOffset) / 48);

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14 }}
      className={`group relative flex flex-col rounded-2xl transition-colors duration-300 ${
        isMine ? 'items-end' : 'items-start'
      } ${highlighted ? 'bg-blue-50/70 p-1.5 ring-2 ring-blue-500/60 dark:bg-blue-950/30' : ''}`}
      onMouseLeave={() => setActionsOpen(false)}
    >
      {/* Group sender label for incoming messages */}
      {isGroup && !isMine && senderDisplayName && (
        <span className="mb-1 px-2 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
          {senderDisplayName}
        </span>
      )}

      {/* Swipe Reply Indicator */}
      {Math.abs(swipeOffset) > 6 && (
        <div
          aria-hidden="true"
          style={{ opacity: swipeProgress, transform: `scale(${0.75 + swipeProgress * 0.25})` }}
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full border ${
            swipeProgress >= 1
              ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
              : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-[#1A2230] dark:text-slate-300'
          } ${swipeOffset < 0 ? 'right-2' : 'left-2'}`}
        >
          <Reply className="h-4 w-4" />
        </div>
      )}

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onContextMenu={(e) => {
          if (window.matchMedia?.('(pointer: coarse)').matches) {
            e.preventDefault();
            setActionsOpen(true);
          }
        }}
        style={{
          transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
          transition: swipeOffset === 0 ? 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
        }}
        className={`relative flex max-w-[86%] items-end gap-1.5 sm:max-w-[70%] ${
          isMine ? 'flex-row-reverse' : 'flex-row'
        }`}
      >
        <div
          onClick={handleBubbleClick}
          className={`relative select-text rounded-3xl px-4 py-2.5 text-[15px] leading-relaxed ${
            message.media && !message.isViewOnce && !message.body && !message.replyTo ? 'p-1.5' : ''
          } ${
            isMine
              ? 'rounded-br-lg bg-blue-600 text-white dark:bg-blue-500'
              : 'rounded-bl-lg bg-slate-100 text-slate-900 dark:bg-[#1A2230] dark:text-slate-100'
          }`}
        >
          {/* Quoted Reply Preview */}
          {message.replyTo && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onJumpToMessage?.(message.replyTo!.messageId);
              }}
              className={`mb-2 block w-full rounded-xl border-l-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                isMine
                  ? 'border-white/80 bg-white/15 text-white hover:bg-white/20'
                  : 'border-blue-600 bg-white/75 text-slate-800 hover:bg-white dark:border-blue-400 dark:bg-[#121822] dark:text-slate-200 dark:hover:bg-[#141C28]'
              }`}
            >
              <div className="truncate font-semibold">
                {message.replyTo.senderName}
              </div>
              <div className={`truncate ${isMine ? 'text-white/85' : 'text-slate-500 dark:text-slate-400'}`}>
                {message.replyTo.preview ||
                  (message.replyTo.messageType === 'video'
                    ? 'Video'
                    : message.replyTo.messageType === 'image'
                      ? 'Photo'
                      : 'Message')}
              </div>
            </button>
          )}

          {message.isViewOnce ? renderViewOnceContent() : renderStandardMedia()}

          {message.body && (
            <p className={`${message.media && !message.isViewOnce ? 'mt-2 px-1 pb-0.5' : ''} whitespace-pre-wrap break-words`}>
              {message.body}
            </p>
          )}
        </div>

        {/* Message contextual actions (Reply + Unsend for sender / Report for receiver) */}
        <div
          className={`flex items-center gap-0.5 transition-opacity ${
            actionsOpen ? 'opacity-100' : 'opacity-0 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 focus-within:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setActionsOpen(false);
              onReply(message);
            }}
            title="Reply"
            aria-label="Reply to message"
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800 dark:hover:text-blue-400"
          >
            <Reply className="h-3.5 w-3.5" />
          </button>

          {isMine ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActionsOpen(false);
                onUnsend(message.id);
              }}
              title="Unsend message"
              aria-label="Unsend message"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActionsOpen(false);
                onReport(message.id);
              }}
              title="Report message"
              aria-label="Report message"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-amber-600 dark:hover:bg-slate-800"
            >
              <Flag className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Long-press / Tap quick action tray on mobile */}
      {actionsOpen && (
        <div className="mt-1 flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1 shadow-sm dark:border-slate-800 dark:bg-[#141A24] sm:hidden">
          <button
            type="button"
            onClick={() => {
              setActionsOpen(false);
              onReply(message);
            }}
            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/30"
          >
            <Reply className="h-3.5 w-3.5" />
            <span>Reply</span>
          </button>
          {isMine ? (
            <button
              type="button"
              onClick={() => {
                setActionsOpen(false);
                onUnsend(message.id);
              }}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Unsend</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setActionsOpen(false);
                onReport(message.id);
              }}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/30"
            >
              <Flag className="h-3.5 w-3.5" />
              <span>Report</span>
            </button>
          )}
        </div>
      )}

      {/* Unboxed Timestamp & Receipt Indicator */}
      <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-400 dark:text-slate-500">
        <span className="tabular-nums">{formatMessageTime(message.createdAt)}</span>
        {message.isViewOnce && (
          <>
            <span aria-hidden="true">·</span>
            <span>
              {message.media?.mediaKind === 'video' ? (
                <Film className="inline h-3 w-3" />
              ) : (
                <ImageIcon className="inline h-3 w-3" />
              )}
            </span>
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
