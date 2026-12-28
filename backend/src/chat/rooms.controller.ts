import { BadRequestException, Controller, Get, Param, Query } from '@nestjs/common';
import { ChatStateService } from './chat-state.service';
import { MessagesService } from './messages.service';

/** REST routes (read-only helpers next to the WebSocket chat). */
@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly state: ChatStateService,
    private readonly messages: MessagesService,
  ) {}

  /** GET /rooms - every room that has users online or stored messages. */
  @Get()
  async list() {
    const stored = await this.messages.roomsWithHistory();
    const online = new Map(this.state.roomSummaries().map((r) => [r.room, r.online]));
    const names = new Set([...stored.map((r) => r.room), ...online.keys()]);
    return [...names]
      .map((room) => {
        const s = stored.find((r) => r.room === room);
        return {
          room,
          online: online.get(room) ?? 0,
          totalMessages: s?.totalMessages ?? 0,
          lastMessageAt: s?.lastMessageAt ?? null,
        };
      })
      .sort((a, b) => b.online - a.online || b.totalMessages - a.totalMessages);
  }

  /** GET /rooms/:room/messages?after=<messageId>&limit=50 - history of one room. */
  @Get(':room/messages')
  async messagesOf(@Param('room') room: string, @Query('after') after?: string, @Query('limit') limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 500);
    if (after) {
      const rows = await this.messages.after(room.toLowerCase(), after, n);
      if (!rows) throw new BadRequestException('"after" must be a valid message id');
      return rows;
    }
    return this.messages.recent(room.toLowerCase(), n);
  }
}
