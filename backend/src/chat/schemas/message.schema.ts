import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MessageType = 'user' | 'system';

/**
 * Collection: messages
 * Every chat message (and every moderation notice such as "X was muted") is stored here,
 * so the history survives a server restart.
 *
 * _id (ObjectId) is used as the message id for state recovery: ObjectIds created by one
 * server process grow in creation order, so "all messages after id X" = { _id: { $gt: X } }.
 */
@Schema({ collection: 'messages', timestamps: { createdAt: true, updatedAt: false } })
export class Message {
  @Prop({ required: true, trim: true })
  room: string;

  @Prop({ required: true, trim: true })
  username: string;

  @Prop({ required: true, maxlength: 1000 })
  text: string;

  @Prop({ type: String, enum: ['user', 'system'], default: 'user' })
  type: MessageType;

  createdAt?: Date;
}

export type MessageDocument = HydratedDocument<Message>;
export const MessageSchema = SchemaFactory.createForClass(Message);

// Main query pattern: messages of one room ordered by id (history + recovery).
MessageSchema.index({ room: 1, _id: 1 });
// Used to seed "most active user" statistics on startup.
MessageSchema.index({ username: 1, type: 1 });
