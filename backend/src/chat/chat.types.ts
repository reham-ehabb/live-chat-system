import { MessageType } from './schemas/message.schema';

/** A message as it is sent to clients. */
export interface ChatMessage {
  id: string;
  room: string;
  username: string;
  text: string;
  type: MessageType;
  createdAt: string;
}

/** One open Socket.IO connection that has joined a room. */
export interface ConnectedUser {
  socketId: string;
  username: string;
  room: string;
  isAdmin: boolean;
  joinedAt: number;
}

export interface PresenceEntry {
  username: string;
  status: 'online' | 'offline';
  room: string | null;
  isAdmin: boolean;
  lastSeen: string;
}

export interface RoomMember {
  username: string;
  isAdmin: boolean;
  muted: boolean;
}

export interface RoomSummary {
  room: string;
  online: number;
}

// ---------- Client -> server payloads ----------

export interface JoinRoomPayload {
  username: string;
  room: string;
  adminKey?: string;
  /** Id of the last message this client already has (state recovery). */
  lastMessageId?: string | null;
}

export interface SendMessagePayload {
  text: string;
}

export interface TypingPayload {
  isTyping: boolean;
}

export interface AdminTargetPayload {
  username: string;
}

export interface AdminMutePayload {
  username: string;
  muted: boolean;
}

// ---------- Acknowledgements ----------

export type Ack<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; error: string; message: string; retryAfterMs?: number };
