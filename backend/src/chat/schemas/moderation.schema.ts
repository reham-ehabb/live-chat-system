import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ModerationAction = 'ban' | 'mute';

/**
 * Collection: moderations
 * One document per active admin action in a room.
 *  - action "ban":  the user was kicked and may not rejoin this room (until an admin unbans).
 *  - action "mute": the user may stay in the room but cannot send messages.
 * Removing the document lifts the action. Stored in MongoDB so it survives a restart.
 */
@Schema({ collection: 'moderations', timestamps: { createdAt: true, updatedAt: false } })
export class Moderation {
  @Prop({ required: true })
  room: string;

  @Prop({ required: true })
  username: string;

  @Prop({ type: String, enum: ['ban', 'mute'], required: true })
  action: ModerationAction;

  @Prop({ required: true })
  by: string;

  createdAt?: Date;
}

export type ModerationDocument = HydratedDocument<Moderation>;
export const ModerationSchema = SchemaFactory.createForClass(Moderation);
ModerationSchema.index({ room: 1, username: 1, action: 1 }, { unique: true });
