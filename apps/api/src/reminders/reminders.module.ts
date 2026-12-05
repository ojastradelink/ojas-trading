import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module';
import { RemindersController } from './reminders.controller';
import { RemindersService } from './reminders.service';

// MailModule is global; InboxModule gives the mailbox (IMAP) for threads and replies.
@Module({
  imports: [InboxModule],
  controllers: [RemindersController],
  providers: [RemindersService],
})
export class RemindersModule {}
