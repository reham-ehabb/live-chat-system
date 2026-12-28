import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ChatStateService } from './chat-state.service';
import {
  Ack,
  AdminMutePayload,
  AdminTargetPayload,
  ChatMessage,
  ConnectedUser,
  JoinRoomPayload,
  RoomMember,
  SendMessagePayload,
  TypingPayload,
} from './chat.types';
import { MessagesService } from './messages.service';
import { ModerationService } from './moderation.service';

const USERNAME_RE = /^[\p{L}\p{N}_.\- ]{2,20}$/u;
const ROOM_RE = /^[\p{L}\p{N}_-]{1,30}$/u;
const MAX_TEXT = 1000;
const TYPING_TIMEOUT_MS = 5000;

const fail = (error: string, message: string, extra: Record<string, unknown> = {}) =>
  ({ ok: false as const, error, message, ...extra });

/**
 * The Socket.IO gateway. It has no port of its own, so it attaches to the same HTTP server
 * as the REST controllers and the SSE stream (one NestJS server, two protocols).
 *
 * Client -> server events: joinRoom, sendMessage, typing, leaveRoom,
 *                          admin:kick, admin:unban, admin:mute
 * Server -> client events: message, typing, roomUsers, presence, notice,
 *                          rateLimited, muteStatus, kicked
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;

  private readonly logger = new Logger(ChatGateway.name);
  /** Per-room promise chain: messages of one room are saved and broadcast strictly in order. */
  private readonly roomQueues = new Map<string, Promise<unknown>>();
  /** Auto-clears a typing indicator if the client stops sending updates. Key: room|username */
  private readonly typingTimers = new Map<string, NodeJS.Timeout>();

  private readonly adminKey: string;
  private readonly rateMax: number;
  private readonly rateWindowMs: number;
  private readonly historyLimit: number;

  constructor(
    private readonly state: ChatStateService,
    private readonly messages: MessagesService,
    private readonly moderation: ModerationService,
    config: ConfigService,
  ) {
    this.adminKey = config.get<string>('ADMIN_KEY') ?? '';
    this.rateMax = Number(config.get('RATE_LIMIT_MAX') ?? 2);
    this.rateWindowMs = Number(config.get('RATE_LIMIT_WINDOW_MS') ?? 1000);
    this.historyLimit = Number(config.get('HISTORY_LIMIT') ?? 50);
  }

  // ======================= connection lifecycle =======================

  handleConnection(client: Socket) {
    this.logger.debug(`connected ${client.id}`);
    // Send the current presence picture right away so the client can render it.
    client.emit('presence', this.presencePayload());
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`disconnected ${client.id}`);
    this.leaveCurrentRoom(client, 'left');
  }

  // ======================= 2.1 rooms (+ 2.3 recovery, 2.6 history) =======================

  @SubscribeMessage('joinRoom')
  async onJoinRoom(@ConnectedSocket() client: Socket, @MessageBody() body: JoinRoomPayload) {
    const username = String(body?.username ?? '').trim();
    const room = String(body?.room ?? '').trim().toLowerCase().replace(/\s+/g, '-');

    if (!USERNAME_RE.test(username) || username.toLowerCase() === 'system') {
      return fail('invalid_username', 'Username must be 2-20 letters, numbers, spaces, _ . or - (and not "system")');
    }
    if (!ROOM_RE.test(room)) {
      return fail('invalid_room', 'Room name must be 1-30 letters, numbers, _ or -');
    }

    const isAdmin = !!this.adminKey && body?.adminKey === this.adminKey;
    if (body?.adminKey && !isAdmin) {
      return fail('invalid_admin_key', 'The admin key is not correct.');
    }
    if (!isAdmin && this.moderation.isBanned(room, username)) {
      return fail('banned', `You were kicked from #${room} and cannot rejoin it.`);
    }

    // A socket is in one room at a time: switching rooms leaves the previous one.
    const previous = this.state.getSocket(client.id);
    if (previous && previous.room === room) this.state.removeSocket(client.id); // re-join same room: no notices
    else if (previous) this.leaveCurrentRoom(client, 'left');

    const alreadyHere = this.state.isInRoom(username, room); // e.g. a second tab
    await client.join(room);
    this.state.addSocket({ socketId: client.id, username, room, isAdmin, joinedAt: Date.now() });

    // 2.3 State recovery: the client sends the id of the last message it has.
    let mode: 'history' | 'recovery' = 'history';
    let messages: ChatMessage[] | null = null;
    if (body?.lastMessageId) {
      messages = await this.messages.after(room, body.lastMessageId);
      if (messages) mode = 'recovery';
    }
    if (!messages) messages = await this.messages.recent(room, this.historyLimit);

    if (!alreadyHere) {
      client.to(room).emit('notice', { room, text: `${username} joined the room`, at: new Date().toISOString() });
    }
    this.emitRoomUsers(room);
    this.broadcastPresence();

    this.logger.log(`${username} joined #${room}${isAdmin ? ' (admin)' : ''} [${mode}: ${messages.length} msg]`);
    return {
      ok: true as const,
      room,
      username,
      isAdmin,
      muted: this.moderation.isMuted(room, username),
      mode,
      messages,
      users: this.roomMembers(room),
      banned: isAdmin ? this.moderation.bannedIn(room) : [],
    };
  }

  @SubscribeMessage('leaveRoom')
  onLeaveRoom(@ConnectedSocket() client: Socket): Ack {
    this.leaveCurrentRoom(client, 'left');
    return { ok: true };
  }

  // ======================= sending (2.4 rate limit, 2.6 persistence, 2.7 mute) =======================

  @SubscribeMessage('sendMessage')
  async onSendMessage(@ConnectedSocket() client: Socket, @MessageBody() body: SendMessagePayload) {
    const user = this.state.getSocket(client.id);
    if (!user) return fail('not_joined', 'Join a room first.');

    const text = String(body?.text ?? '').trim();
    if (!text) return fail('empty', 'Message is empty.');
    if (text.length > MAX_TEXT) return fail('too_long', `Message is longer than ${MAX_TEXT} characters.`);

    if (this.moderation.isMuted(user.room, user.username)) {
      return fail('muted', 'You are muted by an admin and cannot send messages.');
    }

    const rate = this.state.tryConsume(user.username, this.rateMax, this.rateWindowMs);
    if (!rate.allowed) {
      const payload = {
        message: `Slow down: at most ${this.rateMax} messages per ${this.rateWindowMs / 1000}s. Message rejected.`,
        retryAfterMs: rate.retryAfterMs,
      };
      client.emit('rateLimited', payload);
      return fail('rate_limited', payload.message, { retryAfterMs: rate.retryAfterMs });
    }

    this.clearTyping(user.room, user.username);

    const saved = await this.inRoomOrder(user.room, async () => {
      const msg = await this.messages.create(user.room, user.username, text, 'user');
      this.server.to(user.room).emit('message', msg);
      return msg;
    });
    this.state.recordMessage(user.room, user.username);
    return { ok: true as const, message: saved };
  }

  // ======================= 2.2 typing indicator =======================

  @SubscribeMessage('typing')
  onTyping(@ConnectedSocket() client: Socket, @MessageBody() body: TypingPayload): void {
    const user = this.state.getSocket(client.id);
    if (!user || this.moderation.isMuted(user.room, user.username)) return;
    const isTyping = !!body?.isTyping;
    const key = `${user.room}|${user.username}`;
    clearTimeout(this.typingTimers.get(key));
    this.typingTimers.delete(key);

    if (this.state.setTyping(user.room, user.username, isTyping)) {
      // To the OTHER users in the same room only.
      client.to(user.room).emit('typing', { room: user.room, username: user.username, isTyping });
    }
    if (isTyping) {
      this.typingTimers.set(key, setTimeout(() => this.clearTyping(user.room, user.username), TYPING_TIMEOUT_MS));
    }
  }

  // ======================= 2.7 admin: kick / unban / mute =======================

  @SubscribeMessage('admin:kick')
  async onKick(@ConnectedSocket() client: Socket, @MessageBody() body: AdminTargetPayload) {
    const check = this.requireAdminTarget(client, body?.username);
    if (!check.ok) return check;
    const { admin, target } = check;

    // Design: a kick removes the user from the room AND bans them from rejoining that room.
    await this.moderation.set('ban', admin.room, target, admin.username, true);
    for (const socketId of this.state.socketIdsOf(target, admin.room)) {
      const s = this.server.sockets.sockets.get(socketId);
      this.state.removeSocket(socketId);
      this.clearTyping(admin.room, target);
      if (s) {
        s.emit('kicked', { room: admin.room, by: admin.username, message: `You were kicked from #${admin.room} by ${admin.username}.` });
        s.leave(admin.room);
      }
    }
    await this.systemMessage(admin.room, `${target} was kicked by ${admin.username}`);
    this.emitRoomUsers(admin.room, true);
    this.broadcastPresence();
    return { ok: true as const, banned: this.moderation.bannedIn(admin.room) };
  }

  @SubscribeMessage('admin:unban')
  async onUnban(@ConnectedSocket() client: Socket, @MessageBody() body: AdminTargetPayload) {
    const admin = this.state.getSocket(client.id);
    if (!admin?.isAdmin) return fail('forbidden', 'Only admins can do this.');
    const target = String(body?.username ?? '').trim();
    await this.moderation.set('ban', admin.room, target, admin.username, false);
    await this.systemMessage(admin.room, `${target} may rejoin (unbanned by ${admin.username})`);
    return { ok: true as const, banned: this.moderation.bannedIn(admin.room) };
  }

  @SubscribeMessage('admin:mute')
  async onMute(@ConnectedSocket() client: Socket, @MessageBody() body: AdminMutePayload) {
    const check = this.requireAdminTarget(client, body?.username);
    if (!check.ok) return check;
    const { admin, target } = check;
    const muted = body?.muted !== false;

    await this.moderation.set('mute', admin.room, target, admin.username, muted);
    if (muted) this.clearTyping(admin.room, target);
    for (const socketId of this.state.socketIdsOf(target, admin.room)) {
      this.server.to(socketId).emit('muteStatus', { room: admin.room, muted, by: admin.username });
    }
    await this.systemMessage(admin.room, `${target} was ${muted ? 'muted' : 'unmuted'} by ${admin.username}`);
    this.emitRoomUsers(admin.room);
    return { ok: true as const };
  }

  // ======================= helpers =======================

  private requireAdminTarget(client: Socket, rawTarget: unknown) {
    const admin = this.state.getSocket(client.id);
    if (!admin?.isAdmin) return fail('forbidden', 'Only admins can do this.');
    const target = String(rawTarget ?? '').trim();
    if (!target) return fail('no_target', 'No user given.');
    if (target === admin.username) return fail('self', 'You cannot do this to yourself.');
    const targetIsAdmin = this.state.roomUsernames(admin.room).some((u) => u.username === target && u.isAdmin);
    if (targetIsAdmin) return fail('target_admin', 'You cannot moderate another admin.');
    return { ok: true as const, admin, target };
  }

  /** Removes the socket from its room in the state and in Socket.IO, and notifies others. */
  private leaveCurrentRoom(client: Socket, verb: string): ConnectedUser | undefined {
    const user = this.state.removeSocket(client.id);
    if (!user) return undefined;
    client.leave(user.room);
    if (!this.state.isInRoom(user.username, user.room)) {
      this.clearTyping(user.room, user.username);
      this.server.to(user.room).emit('notice', { room: user.room, text: `${user.username} ${verb} the room`, at: new Date().toISOString() });
    }
    this.emitRoomUsers(user.room);
    this.broadcastPresence();
    return user;
  }

  private clearTyping(room: string, username: string): void {
    const key = `${room}|${username}`;
    clearTimeout(this.typingTimers.get(key));
    this.typingTimers.delete(key);
    if (this.state.setTyping(room, username, false)) {
      this.server.to(room).emit('typing', { room, username, isTyping: false });
    }
  }

  private async systemMessage(room: string, text: string): Promise<void> {
    await this.inRoomOrder(room, async () => {
      const msg = await this.messages.create(room, 'system', text, 'system');
      this.server.to(room).emit('message', msg);
    });
  }

  /** Runs `task` after every earlier task of the same room, so ids and broadcasts stay in order. */
  private inRoomOrder<T>(room: string, task: () => Promise<T>): Promise<T> {
    const previous = this.roomQueues.get(room) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.roomQueues.set(room, next);
    next.finally(() => {
      if (this.roomQueues.get(room) === next) this.roomQueues.delete(room);
    }).catch(() => undefined);
    return next;
  }

  private roomMembers(room: string): RoomMember[] {
    return this.state.roomUsernames(room).map((u) => ({ ...u, muted: this.moderation.isMuted(room, u.username) }));
  }

  private emitRoomUsers(room: string, includeBanned = false): void {
    const payload: Record<string, unknown> = { room, users: this.roomMembers(room) };
    if (includeBanned) payload.banned = this.moderation.bannedIn(room);
    this.server.to(room).emit('roomUsers', payload);
  }

  private presencePayload() {
    return {
      users: this.state.presenceList(),
      rooms: this.state.roomSummaries(),
      onlineCount: this.state.onlineUserCount(),
    };
  }

  /** 2.5 Connection state: every presence change goes to ALL connected clients. */
  private broadcastPresence(): void {
    this.server.emit('presence', this.presencePayload());
  }
}
