export interface ParsedStudyRatnaLink {
  rawUrl: string;
  originHost: string;
  videoUrl: string;
  title: string;
  poster: string;
  videoId: string;
  videoKey: string;
  batchId: string;
  subjectId: string;
  subjectIdOriginal: string;
  topicId: string;
  videoType: string;
  subjectSlug: string;
  topicSlug: string;
  subjectName: string;
  topicName: string;
  extraParams: Array<{ key: string; value: string }>;
  isDirectStream: boolean;
}

export interface DiscoveredStream {
  url: string;
  kind: 'hls' | 'dash' | 'mp4' | 'iframe';
}

export interface ResolveResponse {
  reachable: boolean;
  status: number | null;
  contentType: string | null;
  frameAllowed: boolean;
  framePolicyReason: string | null;
  isVerifyGate?: boolean;
  capturedAccessToken?: string | null;
  clearKeys?: Record<string, string>;
  discoveredStreams: DiscoveredStream[];
  resolvedStreamUrl: string | null;
  resolvedIframeUrl: string | null;
  note: string;
}

export interface LectureNote {
  id: string;
  timestampSeconds: number;
  text: string;
  createdAt: string;
}

export type PlaybackMode = 'stream' | 'embed';
export type WorkspaceTab = 'notes' | 'link' | 'embed';
