import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUp,
  Flag,
  Image as ImageIcon,
  Info,
  Loader2,
  LogOut,
  Paperclip,
  Reply,
  Search,
  Send,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { formatUserError, inboxApi, uploadMediaWithProgress } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { ConversationSummary, MessageItem, PeerUser, ReplyPreview } from '../types/inbox';
import { Avatar } from './Avatar';
import { ConfirmDialog } from './ConfirmDialog';
import { MediaLightbox, type ActiveLightboxMedia } from './MediaLightbox';
import { MessageBubble } from './MessageBubble';

interface ChatViewProps {
  conversation: ConversationSummary;
  onBackMobile: () => void;
  sendTyping: (conversationId: string, isTyping: boolean) => void;
}

interface PendingAttachment {
  file: File;
  previewUrl: string;
  kind: 'image' | 'video';
  progress: number;
  uploadData: {
    uploadId: string;
    mimeType: string;
    mediaKind: 'image' | 'video';
    byteSize: number;
  } | null;
  error: string | null;
  uploading: boolean;
}

const ACCEPTED_MEDIA = 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime';
const EMPTY_MESSAGES: MessageItem[] = [];

export function ChatView({ conversation, onBackMobile, sendTyping }: ChatViewProps) {
  const user = useAppStore((s) => s.user)!;
  const onlineMap = useAppStore((s) => s.onlineMap);
  const typingMap = useAppStore((s) => s.typingMap);
  const addToast = useAppStore((s) => s.addToast);
  const messages = useAppStore((s) => s.messagesByConv[conversation.id] ?? EMPTY_MESSAGES);
  const hasMore = useAppStore((s) => Boolean(s.hasMoreByConv[conversation.id]));
  const increaseMessageLimit = useAppStore((s) => s.increaseMessageLimit);

  const [text, setText] = useState('');
  const [isViewOnce, setIsViewOnce] = useState(false);
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [replyingTo, setReplyingTo] = useState<MessageItem | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [inviteSearch, setInviteSearch] = useState('');
  const [invitingUserId, setInvitingUserId] = useState<string | null>(null);
  const [leaveGroupConfirm, setLeaveGroupConfirm] = useState(false);
  const [lightbox, setLightbox] = useState<ActiveLightboxMedia | null>(null);
  const [unsendTargetId, setUnsendTargetId] = useState<string | null>(null);
  const [reportTargetMsgId, setReportTargetMsgId] = useState<string | null>(null);
  const [reportTargetUserId, setReportTargetUserId] = useState<string>(conversation.peer.id);
  const [reportOpen, setReportOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const wasTypingRef = useRef(false);

  const isGroup = conversation.type === 'group';
  const participants = conversation.participants || [];
  const participantIds = new Set(participants.map((p) => p.id));

  const peerPresence = onlineMap[conversation.peer.id];
  const isPeerOnline = peerPresence ? peerPresence.isOnline : conversation.peer.isOnline;
  const peerLastSeen = peerPresence ? peerPresence.lastSeenAt : conversation.peer.lastSeenAt;

  const convTyping = typingMap[conversation.id] || {};
  const typingMembers = participants.filter((p) => p.id !== user.id && convTyping[p.id]);
  const isPeerTyping = isGroup ? typingMembers.length > 0 : Boolean(convTyping[conversation.peer.id]);

  const { data: inviteSearchData, isLoading: loadingInviteUsers } = useQuery({
    queryKey: ['group-invite-users', conversation.id, inviteSearch],
    queryFn: () => inboxApi.searchUsers(inviteSearch),
    enabled: isGroup && infoOpen,
  });

  const invitableUsers: PeerUser[] = (inviteSearchData?.users || []).filter((u) => !participantIds.has(u.id));

  const getSenderDisplayName = (senderId: string): string => {
    if (senderId === user.id) return user.displayName;
    const match = participants.find((p) => p.id === senderId);
    if (match) return match.displayName;
    return conversation.peer.displayName;
  };

  // Auto-resize composer textarea cleanly when text changes
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [text]);

  // Reset transient composer state when switching conversations
  useEffect(() => {
    setReplyingTo(null);
    setHighlightedMsgId(null);
    setInviteSearch('');
    setLeaveGroupConfirm(false);
  }, [conversation.id]);

  // Ensure unread counter clears when opening conversation
  useEffect(() => {
    if (!conversation.id) return;
    if (conversation.unreadCount > 0) {
      void inboxApi.markConversationRead(conversation.id, messages);
    }
  }, [conversation.id, conversation.unreadCount]);

  // Scroll to bottom on conversation switch or newly appended latest message
  const lastMsgId = messages[messages.length - 1]?.id;
  useEffect(() => {
    bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation.id, lastMsgId]);

  // Cleanup preview object URL & timers on unmount or conversation change
  useEffect(() => {
    return () => {
      if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      uploadAbortRef.current?.abort();
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, [conversation.id]);

  const handleTypingChange = (nextVal: string) => {
    setText(nextVal);
    const hasContent = nextVal.trim().length > 0;
    if (hasContent && !wasTypingRef.current) {
      wasTypingRef.current = true;
      sendTyping(conversation.id, true);
    }
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      if (wasTypingRef.current) {
        wasTypingRef.current = false;
        sendTyping(conversation.id, false);
      }
    }, 2200);
  };

  const handleStartReply = (msg: MessageItem) => {
    setReplyingTo(msg);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const buildReplyPreview = (msg: MessageItem): ReplyPreview => {
    const preview = msg.isViewOnce
      ? msg.media?.mediaKind === 'video'
        ? 'View once video'
        : 'View once photo'
      : msg.body
        ? msg.body.replace(/\s+/g, ' ').trim().slice(0, 140)
        : msg.media?.mediaKind === 'video'
          ? 'Video'
          : 'Photo';

    return {
      messageId: msg.id,
      senderId: msg.senderId,
      senderName: getSenderDisplayName(msg.senderId),
      messageType: msg.messageType,
      preview,
    };
  };

  const handleJumpToMessage = (messageId: string) => {
    const targetEl = messageRefs.current.get(messageId);
    if (!targetEl) {
      addToast({ title: 'Original message is outside the loaded window.', variant: 'info' });
      return;
    }
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(messageId);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId(null);
    }, 1600);
  };

  const startUpload = (file: File) => {
    const kind: 'image' | 'video' = file.type.startsWith('video/') ? 'video' : 'image';
    const previewUrl = URL.createObjectURL(file);
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    setAttachment({
      file,
      previewUrl,
      kind,
      progress: 0,
      uploadData: null,
      error: null,
      uploading: true,
    });

    const recipientId = isGroup ? 'group' : conversation.peer.id;

    uploadMediaWithProgress(
      file,
      { conversationId: conversation.id, recipientId },
      (pct) => {
        setAttachment((prev) => (prev ? { ...prev, progress: pct } : prev));
      },
      controller.signal
    )
      .then((res) => {
        setAttachment((prev) =>
          prev ? { ...prev, uploadData: res, progress: 100, uploading: false, error: null } : prev
        );
      })
      .catch((err) => {
        if (err instanceof Error && err.message === 'Upload cancelled') {
          setAttachment(null);
          return;
        }
        setAttachment((prev) =>
          prev
            ? {
                ...prev,
                uploading: false,
                error: formatUserError(err, 'Upload failed'),
              }
            : prev
        );
      });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    startUpload(file);
  };

  const cancelAttachment = () => {
    uploadAbortRef.current?.abort();
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    setAttachment(null);
    setIsViewOnce(false);
  };

  const submitMessage = async () => {
    const trimmed = text.trim();
    if ((!trimmed && !attachment?.uploadData) || attachment?.uploading || sending) return;

    setSending(true);
    if (wasTypingRef.current) {
      wasTypingRef.current = false;
      sendTyping(conversation.id, false);
    }

    const replyToPayload = replyingTo ? buildReplyPreview(replyingTo) : null;

    try {
      const recipientId = isGroup ? 'group' : conversation.peer.id;
      await inboxApi.sendMessage(conversation.id, recipientId, {
        body: trimmed || undefined,
        media: attachment?.uploadData || undefined,
        isViewOnce: attachment?.uploadData ? isViewOnce : false,
        participantIds: conversation.participants?.map((p) => p.id),
        replyTo: replyToPayload,
      });

      setText('');
      setReplyingTo(null);
      if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      setAttachment(null);
      setIsViewOnce(false);
    } catch (err) {
      addToast({
        title: formatUserError(err, 'Failed to send message'),
        variant: 'error',
        actionLabel: 'Retry',
        onAction: () => {
          void submitMessage();
        },
      });
    } finally {
      setSending(false);
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    await submitMessage();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    const isDesktopPointer = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches;
    if (isDesktopPointer) {
      e.preventDefault();
      void submitMessage();
    }
  };

  const handleConfirmUnsend = async () => {
    if (!unsendTargetId) return;
    const id = unsendTargetId;
    setUnsendTargetId(null);
    try {
      await inboxApi.unsendMessage(conversation.id, id);
      addToast({ title: 'Message unsent', variant: 'info' });
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to unsend message'), variant: 'error' });
    }
  };

  const handleConfirmReport = async (reason?: string) => {
    if (!reason) return;
    try {
      await inboxApi.submitReport({
        reportedUserId: reportTargetUserId || conversation.peer.id,
        conversationId: conversation.id,
        messageId: reportTargetMsgId || undefined,
        reason,
      });
      setReportOpen(false);
      setReportTargetMsgId(null);
      addToast({ title: 'Report submitted for review', variant: 'success' });
    } catch (err) {
      addToast({ title: formatUserError(err, 'Failed to submit report'), variant: 'error' });
    }
  };

  const handleInviteMember = async (peer: PeerUser) => {
    setInvitingUserId(peer.id);
    try {
      const res = await inboxApi.sendGroupInvites({
        conversationId: conversation.id,
        groupTitle: conversation.title || 'Group',
        inviteeIds: [peer.id],
        senderProfile: user,
      });
      if (res.sentCount > 0) {
        addToast({ title: `Invitation sent to @${peer.username}`, variant: 'success' });
      } else {
        addToast({ title: `@${peer.username} already has a pending invite`, variant: 'info' });
      }
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to send invite'), variant: 'error' });
    } finally {
      setInvitingUserId(null);
    }
  };

  const handleConfirmLeaveGroup = async () => {
    setLeaveGroupConfirm(false);
    try {
      await inboxApi.leaveGroupConversation(conversation.id);
      addToast({ title: `Left "${conversation.title || 'Group'}"`, variant: 'info' });
      setInfoOpen(false);
      onBackMobile();
    } catch (err) {
      addToast({ title: formatUserError(err, 'Unable to leave group'), variant: 'error' });
    }
  };

  const formatLastSeen = (iso: string) => {
    try {
      const diffMins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
      if (diffMins < 1) return 'Active just now';
      if (diffMins < 60) return `Active ${diffMins}m ago`;
      const diffHours = Math.floor(diffMins / 60);
      if (diffHours < 24) return `Active ${diffHours}h ago`;
      return `Last seen ${new Date(iso).toLocaleDateString()}`;
    } catch {
      return 'Offline';
    }
  };

  const groupTypingLabel =
    typingMembers.length === 1
      ? `${typingMembers[0].displayName} is typing...`
      : typingMembers.length > 1
        ? `${typingMembers.length} people typing...`
        : '';

  return (
    <div className="flex h-full w-full overflow-hidden bg-white dark:bg-[#0B0E14]">
      {/* Main Conversation Column */}
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {/* Conversation Header */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white/90 px-2 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0B0E14]/90 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onBackMobile}
              aria-label="Back to conversations"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800 lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            {isGroup ? (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                <Users className="h-4 w-4" />
              </div>
            ) : (
              <Avatar
                src={conversation.peer.avatarUrl}
                name={conversation.peer.displayName}
                size="sm"
                isOnline={isPeerOnline}
              />
            )}

            <div className="min-w-0">
              <div className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isGroup ? conversation.title || 'Group Chat' : conversation.peer.displayName}
              </div>
              {isGroup ? (
                <div className="flex items-center gap-1.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    {participants.length} {participants.length === 1 ? 'member' : 'members'}
                  </span>
                  {groupTypingLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-blue-600 dark:text-blue-400">{groupTypingLabel}</span>
                    </>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  <span>@{conversation.peer.username}</span>
                  <span aria-hidden="true">·</span>
                  <span className={isPeerOnline ? 'font-medium text-emerald-600 dark:text-emerald-400' : ''}>
                    {isPeerTyping ? 'typing...' : isPeerOnline ? 'Active now' : formatLastSeen(peerLastSeen)}
                  </span>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            aria-label="Conversation info"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${
              infoOpen
                ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Info className="h-5 w-5" />
          </button>
        </header>

        {/* Scrollable Message History */}
        <div
          ref={scrollContainerRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop < 40 && hasMore) {
              increaseMessageLimit(conversation.id);
            }
          }}
          className="flex-1 overflow-y-auto px-3 py-4 sm:px-5"
        >
          {hasMore && (
            <div className="mb-4 flex justify-center">
              <button
                type="button"
                onClick={() => increaseMessageLimit(conversation.id)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>Load older messages</span>
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center py-12 text-center">
              {isGroup ? (
                <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                  <Users className="h-8 w-8" />
                </div>
              ) : (
                <Avatar src={conversation.peer.avatarUrl} name={conversation.peer.displayName} size="xl" isOnline={isPeerOnline} />
              )}
              <h3 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                {isGroup ? conversation.title || 'Group Chat' : conversation.peer.displayName}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {isGroup ? `${participants.length} active members` : `@${conversation.peer.username}`}
              </p>
              <p className="mt-3 max-w-xs text-xs text-slate-400">
                {isGroup
                  ? 'Members who accept your invite can see and send messages here in real time.'
                  : 'Send a message, photo, or View Once video to start this private conversation.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  ref={(el) => {
                    if (el) messageRefs.current.set(msg.id, el);
                    else messageRefs.current.delete(msg.id);
                  }}
                >
                  <MessageBubble
                    message={msg}
                    isMine={msg.senderId === user.id}
                    isGroup={isGroup}
                    senderDisplayName={getSenderDisplayName(msg.senderId)}
                    peerName={conversation.peer.displayName}
                    highlighted={highlightedMsgId === msg.id}
                    onOpenMedia={setLightbox}
                    onReply={handleStartReply}
                    onJumpToMessage={handleJumpToMessage}
                    onUnsend={(id) => setUnsendTargetId(id)}
                    onReport={(id) => {
                      setReportTargetMsgId(id);
                      setReportTargetUserId(msg.senderId);
                      setReportOpen(true);
                    }}
                  />
                </div>
              ))}

              {isPeerTyping && (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <span className="rounded-2xl bg-slate-100 px-3 py-2 dark:bg-[#1A2230]">
                    {isGroup ? groupTypingLabel : `${conversation.peer.displayName} is typing...`}
                  </span>
                </div>
              )}
              <div ref={bottomAnchorRef} />
            </div>
          )}
        </div>

        {/* Active Reply Banner */}
        {replyingTo && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-[#121721] sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 border-l-2 border-blue-600 pl-2.5 dark:border-blue-400">
              <Reply className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Replying to {getSenderDisplayName(replyingTo.senderId)}
                </div>
                <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {buildReplyPreview(replyingTo).preview}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReplyingTo(null)}
              aria-label="Cancel reply"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Attachment Preview + Upload Progress Bar */}
        {attachment && (
          <div className="border-t border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-[#121721] sm:px-5">
            <div className="flex items-center gap-3">
              <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-black/10">
                {attachment.kind === 'image' ? (
                  <img src={attachment.previewUrl} alt="Upload preview" className="h-full w-full object-cover" />
                ) : (
                  <video src={attachment.previewUrl} className="h-full w-full object-cover" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="truncate font-medium text-slate-800 dark:text-slate-200">{attachment.file.name}</span>
                  <span className="tabular-nums text-slate-500">
                    {attachment.uploading ? `${attachment.progress}%` : attachment.error ? 'Failed' : 'Ready'}
                  </span>
                </div>

                {attachment.uploading && (
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150 dark:bg-blue-500"
                      style={{ width: `${attachment.progress}%` }}
                    />
                  </div>
                )}

                {attachment.error && (
                  <div className="mt-1 flex items-center gap-3 text-xs text-red-500">
                    <span className="truncate">{attachment.error}</span>
                    <button
                      type="button"
                      onClick={() => startUpload(attachment.file)}
                      className="shrink-0 font-semibold text-blue-600 hover:underline"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>

              {/* View Once Toggle */}
              <button
                type="button"
                onClick={() => setIsViewOnce((v) => !v)}
                aria-pressed={isViewOnce}
                title="Toggle View Once"
                className={`flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                  isViewOnce
                    ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-[#1A2230] dark:text-slate-200'
                }`}
              >
                <span className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[10px]">
                  1
                </span>
                <span className="whitespace-nowrap">View Once</span>
              </button>

              <button
                type="button"
                onClick={cancelAttachment}
                aria-label="Cancel attachment"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Auto-growing Multi-line Composer */}
        <form
          onSubmit={handleSend}
          className="flex shrink-0 items-end gap-2 border-t border-slate-200 bg-white px-2.5 py-2 pb-safe dark:border-slate-800/80 dark:bg-[#0B0E14] sm:px-4 sm:py-3"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_MEDIA}
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach photo or video"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Paperclip className="h-5 w-5" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => handleTypingChange(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={
              replyingTo
                ? `Reply to ${getSenderDisplayName(replyingTo.senderId)}...`
                : isViewOnce
                  ? 'Optional caption for View Once...'
                  : 'Message...'
            }
            maxLength={4000}
            className="min-h-[44px] max-h-36 min-w-0 flex-1 resize-none overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm leading-snug text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
          />

          <button
            type="submit"
            disabled={(!text.trim() && !attachment?.uploadData) || Boolean(attachment?.uploading) || sending}
            aria-label="Send message"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white transition-colors hover:bg-blue-700 disabled:opacity-40 dark:bg-blue-500 dark:hover:bg-blue-600"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>
      </div>

      {/* Optional Conversation Info Panel */}
      {infoOpen && (
        <aside className="fixed inset-y-0 right-0 z-40 flex w-80 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121721] xl:static">
          <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
            <span className="font-display text-sm font-semibold">{isGroup ? 'Group Details' : 'Details'}</span>
            <button
              type="button"
              onClick={() => setInfoOpen(false)}
              aria-label="Close details"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-6 overflow-y-auto p-5">
            {isGroup ? (
              <>
                <div className="flex flex-col items-center text-center">
                  <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                    <Users className="h-8 w-8" />
                  </div>
                  <h3 className="mt-3 font-display text-base font-bold text-slate-900 dark:text-slate-100">
                    {conversation.title || 'Group Chat'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {participants.length} {participants.length === 1 ? 'member' : 'members'}
                  </p>
                </div>

                {/* Group Members List */}
                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Members ({participants.length})
                  </div>
                  <div className="mt-2.5 space-y-2">
                    {participants.map((member) => {
                      const isSelf = member.id === user.id;
                      const memberOnline = isSelf
                        ? true
                        : (onlineMap[member.id]?.isOnline ?? member.isOnline);
                      return (
                        <div key={member.id} className="flex items-center gap-2.5">
                          <Avatar src={member.avatarUrl} name={member.displayName} size="sm" isOnline={memberOnline} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {member.displayName} {isSelf && <span className="text-slate-400">(You)</span>}
                            </div>
                            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                              @{member.username}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Invite Additional People */}
                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <UserPlus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Invite Members</span>
                  </div>
                  <div className="relative mt-2">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={inviteSearch}
                      onChange={(e) => setInviteSearch(e.target.value)}
                      placeholder="Search @username..."
                      className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#0B0E14] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                    />
                  </div>
                  <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto">
                    {loadingInviteUsers ? (
                      <p className="py-2 text-center text-[11px] text-slate-400">Searching...</p>
                    ) : invitableUsers.length === 0 ? (
                      <p className="py-2 text-center text-[11px] text-slate-400">
                        No other users to invite.
                      </p>
                    ) : (
                      invitableUsers.map((candidate) => (
                        <div
                          key={candidate.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 bg-slate-50/70 px-2.5 py-1.5 dark:border-slate-800 dark:bg-[#0B0E14]/60"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <Avatar src={candidate.avatarUrl} name={candidate.displayName} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                                {candidate.displayName}
                              </div>
                              <div className="truncate text-[11px] text-slate-400">@{candidate.username}</div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={invitingUserId === candidate.id}
                            onClick={() => void handleInviteMember(candidate)}
                            className="shrink-0 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            {invitingUserId === candidate.id ? '...' : 'Invite'}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center text-center">
                <Avatar src={conversation.peer.avatarUrl} name={conversation.peer.displayName} size="xl" isOnline={isPeerOnline} />
                <h3 className="mt-3 font-display text-base font-bold text-slate-900 dark:text-slate-100">
                  {conversation.peer.displayName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">@{conversation.peer.username}</p>
              </div>
            )}

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <ImageIcon className="h-3.5 w-3.5" />
                <span>Shared Media ({messages.filter((m) => m.media && !m.isViewOnce).length})</span>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                View Once photos and videos never remain in shared media.
              </p>
            </div>

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              {isGroup ? (
                <button
                  type="button"
                  disabled={participants.length <= 1}
                  onClick={() => setLeaveGroupConfirm(true)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50/60 px-4 text-xs font-semibold text-red-600 transition-colors hover:bg-red-100/70 disabled:opacity-40 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                >
                  <LogOut className="h-4 w-4" />
                  <span>{participants.length <= 1 ? 'Only member in group' : 'Leave Group'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setReportTargetMsgId(null);
                    setReportTargetUserId(conversation.peer.id);
                    setReportOpen(true);
                  }}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50/60 px-4 text-xs font-semibold text-red-600 transition-colors hover:bg-red-100/70 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
                >
                  <Flag className="h-4 w-4" />
                  <span>Report @{conversation.peer.username}</span>
                </button>
              )}
            </div>
          </div>
        </aside>
      )}

      <MediaLightbox
        media={lightbox}
        onClose={() => {
          if (lightbox?.isViewOnce && lightbox.url.startsWith('blob:')) {
            URL.revokeObjectURL(lightbox.url);
          }
          setLightbox(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(unsendTargetId)}
        title="Unsend this message?"
        description="It will be removed immediately from this conversation for all participants."
        confirmLabel="Unsend"
        danger
        onCancel={() => setUnsendTargetId(null)}
        onConfirm={handleConfirmUnsend}
      />

      <ConfirmDialog
        open={leaveGroupConfirm}
        title={`Leave "${conversation.title || 'Group'}"?`}
        description="You will no longer receive messages from this group unless someone invites you again."
        confirmLabel="Leave Group"
        danger
        onCancel={() => setLeaveGroupConfirm(false)}
        onConfirm={handleConfirmLeaveGroup}
      />

      <ConfirmDialog
        open={reportOpen}
        title={isGroup ? 'Report message' : `Report @${conversation.peer.username}`}
        description="Describe the issue for moderation review."
        confirmLabel="Submit Report"
        requireReason
        reasonPlaceholder="Explain what happened..."
        onCancel={() => {
          setReportOpen(false);
          setReportTargetMsgId(null);
        }}
        onConfirm={handleConfirmReport}
      />
    </div>
  );
}
