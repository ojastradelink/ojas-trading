import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import { Folder, FOLDERS } from '../inbox/imap.service';
import { emailList } from '../mail/email-list';

export const REMINDER_KINDS = ['FOLLOW_UP', 'DEAL_PAYMENT', 'LIFTING', 'DEGUM_PAYMENT'] as const;
export type ReminderKindValue = (typeof REMINDER_KINDS)[number];
export const DEADLINE_KINDS = ['DEAL_PAYMENT', 'LIFTING', 'DEGUM_PAYMENT'] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];

/** Schedule and wording shared by every way of creating or editing a reminder. */
class ReminderFields {
  @ApiPropertyOptional({ description: 'Days between reminders' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(60) intervalDays?: number;

  @ApiPropertyOptional({ description: 'Most reminders to send' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) maxCount?: number;

  @ApiPropertyOptional({ description: 'When the next reminder falls due' })
  @IsOptional() @IsDateString() nextDueAt?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @Transform(emailList) @ArrayMaxSize(20)
  @IsEmail({}, { each: true, message: 'Every recipient must be a valid email address.' }) to?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @Transform(emailList) @ArrayMaxSize(20)
  @IsEmail({}, { each: true, message: 'Every CC must be a valid email address.' }) cc?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) message?: string;
}

/** Follow up an email: one in the mailbox (folder + uid) or one the app sent (emailLogId). */
export class CreateFollowUpDto extends ReminderFields {
  @ApiPropertyOptional({ enum: FOLDERS }) @IsOptional() @IsIn(FOLDERS) folder?: Folder;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) uid?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() emailLogId?: string;
}

export class CreateDealReminderDto extends ReminderFields {
  @ApiProperty({ enum: DEADLINE_KINDS }) @IsIn(DEADLINE_KINDS) kind!: DeadlineKind;
}

export class UpdateReminderDto extends ReminderFields {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) subject?: string;
}

/** What the reviewer approved: the recipients and text actually sent. */
export class SendReminderDto {
  @ApiProperty({ type: [String] })
  @Transform(emailList) @ArrayMinSize(1, { message: 'Add at least one recipient.' }) @ArrayMaxSize(20)
  @IsEmail({}, { each: true, message: 'Every recipient must be a valid email address.' }) to: string[] = [];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @Transform(emailList) @ArrayMaxSize(20)
  @IsEmail({}, { each: true, message: 'Every CC must be a valid email address.' }) cc?: string[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) message?: string;
}

export class SnoozeReminderDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(60) days!: number;
}

export class StopReminderDto {
  @ApiProperty({ enum: ['CLEARED', 'MANUAL'] }) @IsIn(['CLEARED', 'MANUAL']) reason!: 'CLEARED' | 'MANUAL';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ReminderQueryDto {
  @ApiPropertyOptional({ enum: ['due', 'active', 'closed', 'all'], default: 'due' })
  @IsOptional() @IsIn(['due', 'active', 'closed', 'all']) view: 'due' | 'active' | 'closed' | 'all' = 'due';

  @ApiPropertyOptional() @IsOptional() @IsString() dealId?: string;
  @ApiPropertyOptional({ enum: REMINDER_KINDS }) @IsOptional() @IsIn(REMINDER_KINDS) kind?: ReminderKindValue;
}
