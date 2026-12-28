import { Controller, Get, MessageEvent, Query, Sse, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Observable } from 'rxjs';
import { StatsService } from './stats.service';

/**
 * Part 2: live statistics over Server-Sent Events.
 * EventSource cannot send headers, so the admin key is passed as ?key=...
 */
@Controller('stats')
export class StatsController {
  constructor(
    private readonly stats: StatsService,
    private readonly config: ConfigService,
  ) {}

  /** GET /stats?key=ADMIN_KEY - one snapshot (also used by the dashboard to check the key). */
  @Get()
  snapshot(@Query('key') key?: string) {
    this.assertAdmin(key);
    return this.stats.snapshot();
  }

  /** GET /stats/stream?key=ADMIN_KEY - text/event-stream of StatsSnapshot objects. */
  @Sse('stream')
  stream(@Query('key') key?: string): Observable<MessageEvent> {
    this.assertAdmin(key);
    return this.stats.stream();
  }

  private assertAdmin(key?: string) {
    const expected = this.config.get<string>('ADMIN_KEY');
    if (!expected || key !== expected) throw new UnauthorizedException('Invalid admin key');
  }
}
