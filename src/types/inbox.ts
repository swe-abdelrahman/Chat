export type AccountStatus = 'active' | 'suspended' | 'deleted';

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status: AccountStatus;
  createdAt: string;
  lastActiveAt: string;
}

export interface PeerUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status?: AccountStatus;
  isOnline: boolean;
  lastSeenAt: string;
}

export interface ConversationSummary {
  id: string;
  type: 'direct' | 'group';
  title?: string | null;
  createdBy?: string;
  participants?: PeerUser[];
  lastMessageAt: string;
  lastMessagePreview: string | null;
  unreadCount: number;
  peer: PeerUser;
}

export interface GroupInviteItem {
  id: string;
  conversationId: string;
  groupTitle: string;
  inviterId: string;
  inviterUsername: string;
  inviterDisplayName: string;
  inviteeId: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: string;
}

export interface MessageMedia {
  id: string;
  mimeType: string;
  mediaKind: 'image' | 'video';
  byteSize: number;
}

export interface ViewOnceMeta {
  status: 'unopened' | 'opened' | 'expired';
  firstOpenedAt: string | null;
  expiresAt: string | null;
}

export interface ReplyPreview {
  messageId: string;
  senderId: string;
  senderName: string;
  messageType: 'text' | 'image' | 'video';
  preview: string;
}

export interface MessageItem {
  id: string;
  conversationId: string;
  senderId: string;
  recipientId: string;
  messageType: 'text' | 'image' | 'video';
  body: string | null;
  isViewOnce: boolean;
  createdAt: string;
  receiptStatus: 'sent' | 'delivered' | 'read';
  media: MessageMedia | null;
  viewOnce: ViewOnceMeta | null;
  replyTo?: ReplyPreview | null;
}

export interface AdminOverviewData {
  stats: {
    totalUsers: number;
    activeUsers: number;
    onlineUsers: number;
    totalConversations: number;
    totalMessages: number;
    messagesToday: number;
    imagesUploaded: number;
    videosUploaded: number;
    unsentCount: number;
    viewOnce: {
      opened: number;
      unopened: number;
      expired: number;
    };
  };
  dailySeries: Array<{ day: string; messages: number; media: number }>;
}

export interface AdminUserRow {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status: AccountStatus;
  createdAt: string;
  lastActiveAt: string;
  isOnline: boolean;
  messageCount: number;
}

export interface UnsentArchiveRow {
  id: string;
  original_message_id: string;
  conversation_id: string;
  message_type: 'text' | 'image' | 'video';
  original_created_at: string;
  unsent_at: string;
  original_mime_type: string | null;
  original_body: string | null;
  original_media_id: string | null;
  sender_username: string;
  recipient_username: string;
  actor_username: string;
}

export interface ViewOnceAdminRow {
  message_id: string;
  conversation_id: string;
  sender_id: string;
  recipient_id: string;
  media_kind: 'image' | 'video';
  status: 'unopened' | 'opened' | 'expired';
  first_opened_at: string | null;
  expires_at: string;
  created_at: string;
  sender_username: string;
  recipient_username: string;
}

export interface AuditLogRow {
  id: string;
  admin_id: string;
  admin_username: string;
  action: string;
  target_type: string;
  target_id: string;
  reason: string;
  created_at: string;
}

export interface AppSettingsData {
  viewOnceRetentionHours: number;
  maxUploadMb: number;
  allowRegistration: boolean;
}
