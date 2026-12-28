import { Module } from '@nestjs/common';
import { ChatModule } from '../chat/chat.module';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [ChatModule],
  controllers: [StatsController],
  providers: [StatsService],
})
export class StatsModule {}
