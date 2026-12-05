import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsNumber, IsOptional,
  IsString, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/dto/pagination.dto';

export const REVISION_REASONS = ['DIRECT_BILLING', 'BILLING_CHANGED', 'CONTRACT_AMENDED', 'CANCELLED', 'OTHER'] as const;
export const ENTRY_KINDS = ['DEPOSIT', 'DEPOSIT_REFUND', 'PRICE_DIFFERENCE', 'MISC'] as const;
export const ENTRY_STATUSES = ['PENDING', 'PARTIAL', 'SETTLED', 'DISPUTED', 'CANCELLED'] as const;
export const CHAIN_STATUSES = ['OPEN', 'REVISED', 'SETTLED'] as const;
/** Kinds a user may record by hand (deposits come from the deal, refunds from a deposit). */
export const MANUAL_KINDS = ['PRICE_DIFFERENCE', 'MISC'] as const;
export const ALLOCATION_KINDS = ['PAYMENT', 'DEPOSIT_APPLIED', 'ADJUSTED_IN_GOODS_PAYMENT'] as const;
export const OPEN_ENTRY_ACTIONS = ['KEEP', 'CANCEL', 'SETTLED', 'DISPUTED'] as const;

const Money = () => (target: object, key: string) => {
  Type(() => Number)(target, key);
  IsNumber({ maxDecimalPlaces: 2 })(target, key);
};

// ── Chains ──────────────────────────────────────────────────────────────────

export class ChainQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: CHAIN_STATUSES }) @IsOptional() @IsIn(CHAIN_STATUSES) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() partyId?: string;
}

export class CreateChainDto {
  @ApiProperty({ description: 'The original contracts in order: first seller → … → final buyer' })
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true }) dealIds!: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class UpdateChainDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class AddChainDealDto {
  @ApiProperty() @IsString() dealId!: string;
  @ApiProperty({ enum: ['start', 'end'] }) @IsIn(['start', 'end']) at!: 'start' | 'end';
}

// ── Billing revision ───────────────────────────────────────────────────────

export class RevisionPreviewDto {
  @ApiProperty({ description: 'Intermediaries removed from the billing' })
  @IsArray() @ArrayUnique() @IsString({ each: true }) removePartyIds!: string[];
  @ApiPropertyOptional({ description: 'Billing rate per leg, in leg order; blank = first seller\'s rate' })
  @IsOptional() @IsArray() billingRates?: (number | null)[];
}

export class BillingLegDto {
  @ApiProperty() @IsString() sellerPartyId!: string;
  @ApiProperty() @IsString() buyerPartyId!: string;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) quantity!: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) rate!: number;
}

export class RevisionEntryDto {
  @ApiProperty({ description: 'Temporary key, so other rows can refer to this one' }) @IsString() key!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() dealId?: string | null;
  @ApiProperty({ enum: MANUAL_KINDS }) @IsIn(MANUAL_KINDS) kind!: (typeof MANUAL_KINDS)[number];
  @ApiProperty() @IsString() debtorPartyId!: string;
  @ApiProperty() @IsString() creditorPartyId!: string;
  @ApiProperty() @Money() @Min(0.01) amount!: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() quantity?: number | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() rateDiff?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dueDate?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() dependsOnKey?: string | null;
}

export class RevisionDepositDto {
  @ApiProperty() @IsString() depositEntryId!: string;
  @ApiPropertyOptional({ description: 'Held deposit applied against a new entry (same debtor → creditor)' })
  @IsOptional() @Money() @Min(0) applyAmount?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() applyToKey?: string | null;
  @ApiPropertyOptional({ description: 'Held deposit returned by the holder to the payer' })
  @IsOptional() @Money() @Min(0) refundAmount?: number;
  @ApiPropertyOptional({ description: 'Held deposit already deducted from the goods payment' })
  @IsOptional() @Money() @Min(0) goodsAdjustAmount?: number;
  @ApiPropertyOptional({ description: 'Cancel a deposit nothing was paid on (needs settlement:approve)' })
  @IsOptional() @IsBoolean() cancelUnpaid?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}

export class RevisionOpenEntryDto {
  @ApiProperty() @IsString() entryId!: string;
  @ApiProperty({ enum: OPEN_ENTRY_ACTIONS }) @IsIn(OPEN_ENTRY_ACTIONS) action!: (typeof OPEN_ENTRY_ACTIONS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}

export class CommitRevisionDto {
  @ApiProperty() @IsDateString() effectiveDate!: string;
  @ApiProperty({ enum: REVISION_REASONS }) @IsIn(REVISION_REASONS) reason!: (typeof REVISION_REASONS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) reasonNote?: string | null;
  @ApiProperty() @IsArray() @ArrayUnique() @IsString({ each: true }) removePartyIds!: string[];
  @ApiProperty({ type: [BillingLegDto] })
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => BillingLegDto) legs!: BillingLegDto[];
  @ApiPropertyOptional({ type: [RevisionEntryDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => RevisionEntryDto) entries?: RevisionEntryDto[];
  @ApiPropertyOptional({ type: [RevisionDepositDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => RevisionDepositDto) deposits?: RevisionDepositDto[];
  @ApiPropertyOptional({ type: [RevisionOpenEntryDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => RevisionOpenEntryDto) openEntries?: RevisionOpenEntryDto[];
}

// ── Entries ─────────────────────────────────────────────────────────────────

export class EntryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ENTRY_KINDS }) @IsOptional() @IsIn(ENTRY_KINDS) kind?: string;
  @ApiPropertyOptional({ enum: ENTRY_STATUSES }) @IsOptional() @IsIn(ENTRY_STATUSES) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() partyId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() chainId?: string;
}

export class CreateEntryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() chainId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() dealId?: string | null;
  @ApiProperty({ enum: MANUAL_KINDS }) @IsIn(MANUAL_KINDS) kind!: (typeof MANUAL_KINDS)[number];
  @ApiProperty() @IsString() debtorPartyId!: string;
  @ApiProperty() @IsString() creditorPartyId!: string;
  @ApiProperty() @Money() @Min(0.01) amount!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dueDate?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() dependsOnEntryId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) documentRef?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class UpdateEntryDto {
  @ApiPropertyOptional({ description: 'Only while nothing has been recorded against the entry' })
  @IsOptional() @Money() @Min(0.01) amount?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dueDate?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() dependsOnEntryId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() disputed?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) documentRef?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class ReasonDto {
  @ApiProperty() @IsString() @MaxLength(500) reason!: string;
}

export class RefundDto {
  @ApiProperty() @Money() @Min(0.01) amount!: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dueDate?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string | null;
}

export class AllocationDto {
  @ApiProperty({ enum: ALLOCATION_KINDS }) @IsIn(ALLOCATION_KINDS) kind!: (typeof ALLOCATION_KINDS)[number];
  @ApiProperty() @Money() @Min(0.01) amount!: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) reference?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) mode?: string | null;
  @ApiPropertyOptional({ description: 'DEPOSIT_APPLIED: the deposit being used' })
  @IsOptional() @IsString() counterEntryId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
}

export class OffsetDto {
  @ApiProperty() @IsString() entryAId!: string;
  @ApiProperty() @IsString() entryBId!: string;
  @ApiPropertyOptional({ description: 'Defaults to the smaller outstanding' })
  @IsOptional() @Money() @Min(0.01) amount?: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
}
