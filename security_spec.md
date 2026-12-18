# Security Specification — RuangTemu Firestore Rules

## 1. Data Invariants
1. Every document write requires an authenticated, email-verified user (`request.auth != null && request.auth.token.email_verified == true`).
2. `users/{userId}` can only be read, created, or updated by `request.auth.uid == userId`. No PII (`email`, `phone`) is stored on the public/user document.
3. `meetings/{meetingId}` belongs strictly to `ownerId == request.auth.uid` (including private `passcode`, `hasPassword`, and `scheduledAt` fields). List queries and single reads enforce ownership in rules (`resource.data.ownerId == request.auth.uid`).
4. `MeetingRecord` can be created in `'scheduled'` or `'active'` status, transitioned `'scheduled'` -> `'active'` -> `'ended'`, and once `'ended'` no further updates are permitted (terminal state lock).
5. `meetings/{meetingId}/notes/{noteId}` enforces the Master Gate by checking the parent `/meetings/{meetingId}` document's `ownerId == request.auth.uid`.
6. All `createdAt` and `updatedAt` timestamps must match `request.time`. All IDs match `^[a-zA-Z0-9_\-]+$` with length `<= 128`.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/write on `/meetings/m1` -> denied by auth gate.
2. Unverified email token (`email_verified: false`) writing `/users/uid1` -> denied by `isVerifiedUser()`.
3. Shadow field injection (`{ ownerId: uid, ..., isAdmin: true }`) on `/meetings/m1` -> denied by `hasOnly(...)`.
4. Identity spoofing (`ownerId: "victim-uid"`) when creating `/meetings/m2` -> denied by `data.ownerId == request.auth.uid`.
5. Oversized `title` (500 chars) on `/meetings/m2` -> denied by `data.title.size() <= 80`.
6. Invalid `roomCode` containing spaces or slashes (`"bad room/1"`) -> denied by `matches('^[a-z0-9\\-_]+$')`.
7. Poisoned document ID (`"../../bad$id"` or 200-char string) on `/meetings/{meetingId}` -> denied by `isValidId(meetingId)`.
8. Forged client timestamp (`createdAt: 2020-01-01`) -> denied by `data.createdAt == request.time`.
9. Updating immutable `ownerId`, `roomCode`, or `createdAt` on `/meetings/m1` -> denied by `affectedKeys().hasOnly(...)` and equality checks.
10. Updating a `MeetingRecord` after `status == 'ended'` -> denied by terminal state lock.
11. Unscoped `list` query on `/meetings` without `where('ownerId', '==', uid)` -> denied by `resource.data.ownerId == request.auth.uid`.
12. Creating a note under `/meetings/{otherUserMeeting}/notes/n1` -> denied by parent `get()` Master Gate.
13. Non-admin user creating/updating `/turnSettings/default` or listing `/turnSettings` -> denied by `isAdmin()` and `allow list: if false`.
