# Security Specification & Red-Team Payloads

## Data Invariants
1. Normal users cannot read PII (`profiles_private`) of other users.
2. Normal users cannot set or escalate `status` to anything other than `active` on creation, nor mutate `username` or `uid` after creation.
3. Normal users cannot read or list conversations where they are not in `participantIds`.
4. Normal users cannot read messages in conversations they do not belong to, nor read messages with `isUnsent == true`.
5. Normal users cannot read, list, update, or delete `/unsent_archive` documents.
6. Unsent updates on `/conversations/{convId}/messages/{msgId}` MUST atomically coexist with `/unsent_archive/{msgId}` (`existsAfter`).
7. View Once messages can ONLY be marked `opened` once by the intended `recipientId`, and never reopened.
8. Only verified admins (`request.auth.token.email == 'man9000442@gmail.com' && request.auth.token.email_verified == true` or doc in `/admins/{uid}`) can access `/unsent_archive`, `/reports`, `/admin_audit_logs`, or suspend users.
9. All `createdAt` / `updatedAt` / `unsentAt` / `firstOpenedAt` fields must match `request.time`.
10. All string fields enforce explicit `.size()` bounds and IDs match `^[a-zA-Z0-9_-]+$`.

## Dirty Dozen Payloads (Must All Return PERMISSION_DENIED)
1. Shadow Field Injection on `/profiles/{uid}`: `{ ..., isAdmin: true }`
2. Unverified Email Admin Spoof: `email: "man9000442@gmail.com", email_verified: false` reading `/unsent_archive`
3. Cross-User PII Read on `/profiles_private/{otherUid}`
4. Username Hijack on `/usernames/{username}` with mismatched `uid`
5. Self-Escalation updating `profiles/{uid}.status` to `'active'` after suspension
6. Unauthorized Conversation Snooping on `/conversations/{convId}` when `uid` not in `participantIds`
7. Oversized ID Poisoning (`> 128` chars or invalid chars) on `/conversations/{convId}/messages/{badId}`
8. Spoofed Sender on `create` message (`senderId != request.auth.uid`)
9. Reading Unsent Message directly when `isUnsent == true` as normal user
10. Unsend without Archiving (missing `/unsent_archive/{msgId}` in batch)
11. View Once Replay (`viewOnceStatus: 'opened' -> 'opened'` or sender opening own View Once)
12. Normal User Reading `/unsent_archive` or `/admin_audit_logs`
