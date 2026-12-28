export interface ChatMessage {
  id: string;
  room: string;
  username: string;
  text: string;
  type: 'user' | 'system';
  createdAt: string;
}

export interface RoomMember {
  username: string;
  isAdmin: boolean;
  muted: boolean;
}

export interface PresenceEntry {
  username: string;
  status: 'online' | 'offline';
  room: string | null;
  isAdmin: boolean;
  lastSeen: string;
}

export interface PresencePayload {
  users: PresenceEntry[];
  rooms: { room: string; online: number }[];
  onlineCount: number;
}

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: string; message: string; retryAfterMs?: number };

export interface JoinAck {
  room: string;
  username: string;
  isAdmin: boolean;
  muted: boolean;
  mode: 'history' | 'recovery';
  messages: ChatMessage[];
  users: RoomMember[];
  banned: string[];
}

export interface StatsSnapshot {
  generatedAt: string;
  uptimeSeconds: number;
  messagesPerMinute: number;
  largestRoom: { room: string; online: number } | null;
  mostActiveUser: { username: string; messages: number } | null;
  mostActiveUserLastMinute: { username: string; messages: number } | null;
  connectedUsers: number;
  connections: number;
  rooms: { room: string; online: number; messagesLastMinute: number; totalMessages: number }[];
  topUsers: { username: string; messages: number }[];
}
