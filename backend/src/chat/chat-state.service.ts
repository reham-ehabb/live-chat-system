import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { ConnectedUser, PresenceEntry, RoomSummary } from './chat.types';

/**
 * In-memory server state for the live chat.
 *
 * Data structures (the lab only had one global broadcast; these replace it):
 *   sockets       Map<socketId, ConnectedUser>        who each connection is and which room it is in
 *   rooms         Map<room, Set<socketId>>             members of every room (O(1) join/leave)
 *   presence      Map<username, PresenceEntry>         online/offline status of every user seen
 *   sendLog       Map<username, number[]>              timestamps of accepted messages (rate limiting)
 *   typing        Map<room, Set<username>>             who is typing in each room
 *   activity      Array<{at, room, username}>          messages in the last 60 s (messages/minute)
 *   userCounts    Map<username, number>                total messages per user (most active user)
 *   roomCounts    Map<room, number>                    total messages per room
 *
 * `changes$` fires whenever something the statistics depend on changes, so the SSE stream
 * can push an update immediately.
 */
@Injectable()
export class ChatStateService {
  private readonly sockets = new Map<string, ConnectedUser>();
  private readonly rooms = new Map<string, Set<string>>();
  private readonly presence = new Map<string, PresenceEntry>();
  private readonly sendLog = new Map<string, number[]>();
  private readonly typing = new Map<string, Set<string>>();
  private activity: { at: number; room: string; username: string }[] = [];
  private readonly userCounts = new Map<string, number>();
  private readonly roomCounts = new Map<string, number>();
  private readonly startedAt = Date.now();

  readonly changes$ = new Subject<void>();

  // ---------------- connections & rooms ----------------

  getSocket(socketId: string): ConnectedUser | undefined {
    return this.sockets.get(socketId);
  }

  addSocket(user: ConnectedUser): void {
    this.sockets.set(user.socketId, user);
    let members = this.rooms.get(user.room);
    if (!members) {
      members = new Set();
      this.rooms.set(user.room, members);
    }
    members.add(user.socketId);
    this.refreshPresence(user.username);
    this.changes$.next();
  }

  /** Removes a connection from its room. Returns what it was, or undefined if unknown. */
  removeSocket(socketId: string): ConnectedUser | undefined {
    const user = this.sockets.get(socketId);
    if (!user) return undefined;
    this.sockets.delete(socketId);
    const members = this.rooms.get(user.room);
    if (members) {
      members.delete(socketId);
      if (members.size === 0) this.rooms.delete(user.room);
    }
    this.refreshPresence(user.username);
    this.changes$.next();
    return user;
  }

  /** Socket ids of one username inside one room (a user may have several tabs open). */
  socketIdsOf(username: string, room: string): string[] {
    const ids: string[] = [];
    for (const id of this.rooms.get(room) ?? []) {
      if (this.sockets.get(id)?.username === username) ids.push(id);
    }
    return ids;
  }

  isInRoom(username: string, room: string): boolean {
    return this.socketIdsOf(username, room).length > 0;
  }

  /** Unique usernames in a room. */
  roomUsernames(room: string): { username: string; isAdmin: boolean }[] {
    const byName = new Map<string, boolean>();
    for (const id of this.rooms.get(room) ?? []) {
      const u = this.sockets.get(id);
      if (u) byName.set(u.username, (byName.get(u.username) ?? false) || u.isAdmin);
    }
    return [...byName.entries()]
      .map(([username, isAdmin]) => ({ username, isAdmin }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  roomSummaries(): RoomSummary[] {
    return [...this.rooms.keys()]
      .map((room) => ({ room, online: this.roomUsernames(room).length }))
      .sort((a, b) => b.online - a.online || a.room.localeCompare(b.room));
  }

  connectionCount(): number {
    return this.sockets.size;
  }

  onlineUserCount(): number {
    let n = 0;
    for (const p of this.presence.values()) if (p.status === 'online') n++;
    return n;
  }

  // ---------------- presence ----------------

  /** Recomputes one user's presence from their open connections. */
  private refreshPresence(username: string): void {
    const mine = [...this.sockets.values()].filter((s) => s.username === username);
    const latest = mine.sort((a, b) => b.joinedAt - a.joinedAt)[0];
    const previous = this.presence.get(username);
    this.presence.set(username, {
      username,
      status: latest ? 'online' : 'offline',
      room: latest ? latest.room : (previous?.room ?? null),
      isAdmin: mine.some((s) => s.isAdmin) || (!latest && (previous?.isAdmin ?? false)),
      lastSeen: new Date().toISOString(),
    });
  }

  presenceList(): PresenceEntry[] {
    return [...this.presence.values()].sort(
      (a, b) => (a.status === b.status ? a.username.localeCompare(b.username) : a.status === 'online' ? -1 : 1),
    );
  }

  // ---------------- rate limiting (sliding window) ----------------

  /**
   * Returns whether `username` may send now. At most `max` accepted messages in any
   * `windowMs` window. When allowed, the send is recorded.
   */
  tryConsume(username: string, max: number, windowMs: number): { allowed: boolean; retryAfterMs: number } {
    const now = Date.now();
    const recent = (this.sendLog.get(username) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      this.sendLog.set(username, recent);
      return { allowed: false, retryAfterMs: windowMs - (now - recent[0]) };
    }
    recent.push(now);
    this.sendLog.set(username, recent);
    return { allowed: true, retryAfterMs: 0 };
  }

  // ---------------- typing ----------------

  /** Returns true if the typing state actually changed. */
  setTyping(room: string, username: string, isTyping: boolean): boolean {
    let set = this.typing.get(room);
    if (!set) {
      set = new Set();
      this.typing.set(room, set);
    }
    const had = set.has(username);
    if (isTyping) set.add(username);
    else set.delete(username);
    if (set.size === 0) this.typing.delete(room);
    return had !== isTyping;
  }

  // ---------------- statistics ----------------

  seedCounts(users: Map<string, number>, rooms: Map<string, number>): void {
    for (const [u, n] of users) this.userCounts.set(u, n);
    for (const [r, n] of rooms) this.roomCounts.set(r, n);
    this.changes$.next();
  }

  recordMessage(room: string, username: string): void {
    const now = Date.now();
    this.activity.push({ at: now, room, username });
    this.pruneActivity(now);
    this.userCounts.set(username, (this.userCounts.get(username) ?? 0) + 1);
    this.roomCounts.set(room, (this.roomCounts.get(room) ?? 0) + 1);
    this.changes$.next();
  }

  /** Messages in the last 60 seconds (optionally only one room). */
  messagesLastMinute(room?: string): number {
    const now = Date.now();
    this.pruneActivity(now);
    return room ? this.activity.filter((a) => a.room === room).length : this.activity.length;
  }

  /** Users ranked by messages in the last 60 seconds. */
  activeUsersLastMinute(): { username: string; messages: number }[] {
    this.pruneActivity(Date.now());
    const counts = new Map<string, number>();
    for (const a of this.activity) counts.set(a.username, (counts.get(a.username) ?? 0) + 1);
    return [...counts.entries()].map(([username, messages]) => ({ username, messages })).sort((a, b) => b.messages - a.messages);
  }

  /** Users ranked by total messages (MongoDB history + live). */
  topUsers(limit = 5): { username: string; messages: number }[] {
    return [...this.userCounts.entries()]
      .map(([username, messages]) => ({ username, messages }))
      .sort((a, b) => b.messages - a.messages || a.username.localeCompare(b.username))
      .slice(0, limit);
  }

  roomTotal(room: string): number {
    return this.roomCounts.get(room) ?? 0;
  }

  knownRooms(): string[] {
    return [...new Set([...this.rooms.keys(), ...this.roomCounts.keys()])];
  }

  uptimeSeconds(): number {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  private pruneActivity(now: number): void {
    if (this.activity.length && now - this.activity[0].at >= 60_000) {
      this.activity = this.activity.filter((a) => now - a.at < 60_000);
    }
  }
}
