export type NetworkQualityLevel = 'good' | 'low' | 'very-low';

export type ScreenQualityTier = '720p' | '480p' | '360p';

export type CameraAspectRatio = '16:9' | '4:3';

export interface Participant {
  id: string;
  name: string;
  camOn: boolean;
  micOn: boolean;
  screenSharing: boolean;
  handRaised?: boolean;
  networkQuality?: NetworkQualityLevel;
  joinedAt: number;
}

export interface RelayedScreenFrame {
  senderId: string;
  senderName: string;
  dataUrl: string;
  width: number;
  height: number;
  fpsMode: 'static' | 'motion';
  updatedAt: number;
}

export interface SharedSnapshot {
  id: string;
  senderId: string;
  senderName: string;
  title: string;
  dataUrl: string;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  hasTts?: boolean;
}

export interface RecordedClip {
  id: string;
  roomCode?: string;
  url: string;
  watermarkedUrl?: string;
  filename: string;
  durationSec: number;
  createdAt: number;
  expiresAt?: number;
  autoStopped?: boolean;
  sizeBytes: number;
  watermarkedSizeBytes?: number;
  mimeType: string;
}

export interface MeetingRecord {
  id: string;
  ownerId: string;
  roomCode: string;
  title: string;
  status: 'scheduled' | 'active' | 'ended';
  participantCount: number;
  scheduledAt?: number;
  scheduledEndAt?: number;
  hasPassword?: boolean;
  passcode?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduledInviteInfo {
  roomCode: string;
  title?: string;
  scheduledAt?: number;
  scheduledEndAt?: number;
}

export interface MeetingNote {
  id: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export type TtsVoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type ShareMode = 'none' | 'screen-all' | 'snapshot';

export type SidePanelTab = 'none' | 'participants' | 'chat' | 'notes' | 'recordings';

export type VirtualBgMode = 'none' | 'blur' | 'image';

export interface VirtualBgPreset {
  id: string;
  label: string;
  dataUrl: string;
}

export interface SharedDocumentMeta {
  id: string;
  senderId: string;
  senderName: string;
  title: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'html';
  totalPages: number;
  currentPage: number;
  aspectRatio: number;
  updatedAt: number;
}

export type AnnotationTool = 'pen' | 'highlighter' | 'arrow' | 'rect' | 'eraser';

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface AnnotationStroke {
  id: string;
  senderId: string;
  senderName: string;
  tool: 'pen' | 'highlighter' | 'arrow' | 'rect';
  color: string;
  width: number;
  points: AnnotationPoint[];
  scopeKey: string;
  createdAt: number;
}

export type PresentationLayoutMode = 'auto' | 'side-by-side' | 'top-bottom';

export type EffectivePresentationLayout = 'side-by-side' | 'top-bottom';

export interface PresentationViewport {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface DomainTransitionConfig {
  enabled: boolean;
  oldBrandName: string;
  newBrandName: string;
  newDomain: string;
  startedAt: number;
  durationDays: number;
  updatedAt?: number;
}

export type AnnouncementDisplayMode = 'popup' | 'fullscreen';

export type AnnouncementTargetSite = 'both' | 'rapatonline' | 'ziiyou';

export interface SiteAnnouncementConfig {
  enabled: boolean;
  showTransitionLogo: boolean;
  transitionBadgeText: string;
  title: string;
  message: string;
  displayMode: AnnouncementDisplayMode;
  targetSite: AnnouncementTargetSite;
  buttonUrl: string;
  buttonText: string;
  updatedAt?: number;
}

export interface AppDownloadsConfig {
  enabled: boolean;
  windowsUrl: string;
  windowsVersion: string;
  windowsFileSize: string;
  androidUrl: string;
  androidVersion: string;
  androidFileSize: string;
  updatedAt?: number;
}

export interface TurnConfig {
  url: string;
  username: string;
  credential: string;
}

export interface SfuConfig {
  enabled: boolean;
  url: string;
  apiKey: string;
  apiSecret: string;
  updatedAt?: number;
}

export interface SfuPublicStatus {
  enabled: boolean;
  configured: boolean;
  url: string;
  source: 'env' | 'admin' | 'none';
  authValid?: boolean;
  authError?: string;
}

export interface MediaHealthStatus {
  lastCheckedAt: number;
  nextCheckAt: number;
  intervalMs: number;
  sfu: {
    configured: boolean;
    enabled: boolean;
    source: 'env' | 'admin' | 'none';
    url: string;
    healthy: boolean;
    statusCode: number;
    error: string;
  };
  turn: {
    configured: boolean;
    url: string;
    healthy: boolean;
    udpOk: boolean;
    tcpOk: boolean;
    error: string;
  };
  hasIssue: boolean;
}

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  photoUrl?: string;
  createdAt: number;
  updatedAt: number;
}
