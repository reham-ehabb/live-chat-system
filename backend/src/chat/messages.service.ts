import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ChatMessage } from './chat.types';
import { Message, MessageType } from './schemas/message.schema';

interface RawMessage {
  _id: Types.ObjectId;
  room: string;
  username: string;
  text: string;
  type: MessageType;
  createdAt?: Date;
}

const toChatMessage = (m: RawMessage): ChatMessage => ({
  id: String(m._id),
  room: m.room,
  username: m.username,
  text: m.text,
  type: m.type ?? 'user',
  createdAt: (m.createdAt ?? new Date()).toISOString(),
});

/** All MongoDB access for chat messages. */
@Injectable()
export class MessagesService {
  constructor(@InjectModel(Message.name) private readonly messageModel: Model<Message>) {}

  async create(room: string, username: string, text: string, type: MessageType = 'user'): Promise<ChatMessage> {
    const doc = await this.messageModel.create({ room, username, text, type });
    return toChatMessage(doc.toObject() as unknown as RawMessage);
  }

  /** The newest `limit` messages of a room, oldest first. */
  async recent(room: string, limit: number): Promise<ChatMessage[]> {
    const docs = await this.messageModel
      .find({ room })
      .sort({ _id: -1 })
      .limit(limit)
      .lean<RawMessage[]>()
      .exec();
    return docs.reverse().map(toChatMessage);
  }

  /**
   * State recovery: every message of the room that came after `lastMessageId`, oldest first.
   * Returns null when the id is not a valid ObjectId (the caller then falls back to history).
   */
  async after(room: string, lastMessageId: string, limit = 1000): Promise<ChatMessage[] | null> {
    if (!Types.ObjectId.isValid(lastMessageId)) return null;
    const docs = await this.messageModel
      .find({ room, _id: { $gt: new Types.ObjectId(lastMessageId) } })
      .sort({ _id: 1 })
      .limit(limit)
      .lean<RawMessage[]>()
      .exec();
    return docs.map(toChatMessage);
  }

  /** Rooms that have at least one stored message. */
  async roomsWithHistory(): Promise<{ room: string; totalMessages: number; lastMessageAt: string | null }[]> {
    const rows = await this.messageModel
      .aggregate<{ _id: string; total: number; last: Date }>([
        { $match: { type: 'user' } },
        { $group: { _id: '$room', total: { $sum: 1 }, last: { $max: '$createdAt' } } },
        { $sort: { total: -1 } },
      ])
      .exec();
    return rows.map((r) => ({
      room: r._id,
      totalMessages: r.total,
      lastMessageAt: r.last ? new Date(r.last).toISOString() : null,
    }));
  }

  /** Message counts per user and per room (user messages only), used to seed statistics. */
  async countsByUserAndRoom(): Promise<{ users: Map<string, number>; rooms: Map<string, number> }> {
    const [byUser, byRoom] = await Promise.all([
      this.messageModel
        .aggregate<{ _id: string; n: number }>([{ $match: { type: 'user' } }, { $group: { _id: '$username', n: { $sum: 1 } } }])
        .exec(),
      this.messageModel
        .aggregate<{ _id: string; n: number }>([{ $match: { type: 'user' } }, { $group: { _id: '$room', n: { $sum: 1 } } }])
        .exec(),
    ]);
    return {
      users: new Map(byUser.map((r) => [r._id, r.n])),
      rooms: new Map(byRoom.map((r) => [r._id, r.n])),
    };
  }
}
