import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ChatStateService } from './chat-state.service';
import { ChatGateway } from './chat.gateway';
import { MessagesService } from './messages.service';
import { ModerationService } from './moderation.service';
import { RoomsController } from './rooms.controller';
import { Message, MessageSchema } from './schemas/message.schema';
import { Moderation, ModerationSchema } from './schemas/moderation.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Message.name, schema: MessageSchema },
      { name: Moderation.name, schema: ModerationSchema },
    ]),
  ],
  controllers: [RoomsController],
  providers: [ChatStateService, MessagesService, ModerationService, ChatGateway],
  exports: [ChatStateService, MessagesService],
})
export class ChatModule {}
