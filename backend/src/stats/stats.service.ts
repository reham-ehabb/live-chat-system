import { Injectable, Logger, MessageEvent, OnModuleInit } from '@nestjs/common';
import { interval, map, merge, Observable, startWith, throttleTime, asyncScheduler } from 'rxjs';
import { ChatStateService } from '../chat/chat-state.service';
import { MessagesService } from '../chat/messages.service';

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

@Injectable()
export class StatsService implements OnModuleInit {
  private readonly logger = new Logger(StatsService.name);

  constructor(
    private readonly state: ChatStateService,
    private readonly messages: MessagesService,
  ) {}

  /** Seed per-user / per-room totals from MongoDB so stats stay correct after a restart. */
  async onModuleInit() {
    const { users, rooms } = await this.messages.countsByUserAndRoom();
    this.state.seedCounts(users, rooms);
    this.logger.log(`Seeded statistics: ${users.size} user(s), ${rooms.size} room(s)`);
  }

  snapshot(): StatsSnapshot {
    const online = new Map(this.state.roomSummaries().map((r) => [r.room, r.online]));
    const rooms = this.state
      .knownRooms()
      .map((room) => ({
        room,
        online: online.get(room) ?? 0,
        messagesLastMinute: this.state.messagesLastMinute(room),
        totalMessages: this.state.roomTotal(room),
      }))
      .sort((a, b) => b.online - a.online || b.messagesLastMinute - a.messagesLastMinute || b.totalMessages - a.totalMessages);

    const largest = rooms.find((r) => r.online > 0) ?? null;
    const topUsers = this.state.topUsers(5);
    const activeNow = this.state.activeUsersLastMinute();

    return {
      generatedAt: new Date().toISOString(),
      uptimeSeconds: this.state.uptimeSeconds(),
      messagesPerMinute: this.state.messagesLastMinute(),
      largestRoom: largest ? { room: largest.room, online: largest.online } : null,
      mostActiveUser: topUsers[0] ?? null,
      mostActiveUserLastMinute: activeNow[0] ?? null,
      connectedUsers: this.state.onlineUserCount(),
      connections: this.state.connectionCount(),
      rooms,
      topUsers,
    };
  }

  /**
   * The SSE stream: an update immediately on connect, right after every change
   * (join, leave, message - throttled to at most ~3 per second), and every 2 s as a
   * heartbeat so "messages per minute" decays as the 60-second window moves.
   */
  stream(): Observable<MessageEvent> {
    const onChange = this.state.changes$.pipe(throttleTime(300, asyncScheduler, { leading: true, trailing: true }));
    return merge(onChange, interval(2000)).pipe(
      startWith(0),
      map(() => ({ data: this.snapshot() }) as MessageEvent),
    );
  }
}
