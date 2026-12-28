import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Moderation, ModerationAction } from './schemas/moderation.schema';

/**
 * Keeps bans (from kicks) and mutes.
 * In memory: Map<room, Set<username>> per action, so checks on every message are O(1).
 * In MongoDB: the `moderations` collection, loaded on startup so actions survive a restart.
 */
@Injectable()
export class ModerationService implements OnModuleInit {
  private readonly logger = new Logger(ModerationService.name);
  private readonly banned = new Map<string, Set<string>>();
  private readonly muted = new Map<string, Set<string>>();

  constructor(@InjectModel(Moderation.name) private readonly model: Model<Moderation>) {}

  async onModuleInit() {
    const rows = await this.model.find().lean().exec();
    for (const r of rows) this.setFor(this.mapFor(r.action), r.room).add(r.username);
    this.logger.log(`Loaded ${rows.length} moderation record(s) from MongoDB`);
  }

  isBanned(room: string, username: string): boolean {
    return this.banned.get(room)?.has(username) ?? false;
  }

  isMuted(room: string, username: string): boolean {
    return this.muted.get(room)?.has(username) ?? false;
  }

  mutedIn(room: string): string[] {
    return [...(this.muted.get(room) ?? [])];
  }

  bannedIn(room: string): string[] {
    return [...(this.banned.get(room) ?? [])];
  }

  async set(action: ModerationAction, room: string, username: string, by: string, active: boolean): Promise<void> {
    const map = this.mapFor(action);
    if (active) {
      this.setFor(map, room).add(username);
      await this.model
        .updateOne({ room, username, action }, { $setOnInsert: { room, username, action, by } }, { upsert: true })
        .exec();
    } else {
      map.get(room)?.delete(username);
      await this.model.deleteOne({ room, username, action }).exec();
    }
  }

  private mapFor(action: ModerationAction) {
    return action === 'ban' ? this.banned : this.muted;
  }

  private setFor(map: Map<string, Set<string>>, room: string): Set<string> {
    let s = map.get(room);
    if (!s) {
      s = new Set();
      map.set(room, s);
    }
    return s;
  }
}
