import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { RequestUser } from '../common/types/request-user';
import {
  AddChainDealDto, AllocationDto, ChainQueryDto, CommitRevisionDto, CreateChainDto, CreateEntryDto,
  EntryQueryDto, OffsetDto, ReasonDto, RefundDto, RevisionPreviewDto, UpdateChainDto, UpdateEntryDto,
} from './settlement.dto';
import { SettlementService } from './settlement.service';

function ctx(req: Request) {
  return {
    ipAddress: (req.headers['x-forwarded-for'] as string) ?? req.ip,
    userAgent: req.headers['user-agent'],
  };
}

/**
 * Trade chains, billing revisions and the settlement ledger.
 * Cancelling, offsetting and voiding also need settlement:approve (checked in the service,
 * so a revision that cancels nothing stays open to anyone with settlement:update).
 */
@ApiTags('Settlements')
@ApiBearerAuth()
@Controller('settlements')
export class SettlementController {
  constructor(private readonly svc: SettlementService) {}

  // ── Chains ──
  @Get('chains') @RequirePermissions('settlement:read')
  listChains(@CurrentUser() u: RequestUser, @Query() q: ChainQueryDto) { return this.svc.listChains(u, q); }

  @Post('chains') @RequirePermissions('settlement:create')
  createChain(@CurrentUser() u: RequestUser, @Body() dto: CreateChainDto, @Req() r: Request) { return this.svc.createChain(u, dto, ctx(r)); }

  @Get('chains/:id') @RequirePermissions('settlement:read')
  getChain(@Param('id') id: string, @CurrentUser() u: RequestUser) { return this.svc.getChain(u, id); }

  @Patch('chains/:id') @RequirePermissions('settlement:update')
  updateChain(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: UpdateChainDto, @Req() r: Request) {
    return this.svc.updateChain(u, id, dto, ctx(r));
  }

  @Post('chains/:id/deals') @RequirePermissions('settlement:update')
  addDeal(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: AddChainDealDto, @Req() r: Request) {
    return this.svc.addDeal(u, id, dto, ctx(r));
  }

  @Delete('chains/:id') @RequirePermissions('settlement:delete')
  deleteChain(@Param('id') id: string, @CurrentUser() u: RequestUser, @Req() r: Request) { return this.svc.deleteChain(u, id, ctx(r)); }

  // ── Billing revision ──
  @Post('chains/:id/revisions/preview') @RequirePermissions('settlement:read')
  preview(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: RevisionPreviewDto) {
    return this.svc.previewRevision(u, id, dto);
  }

  @Post('chains/:id/revisions') @RequirePermissions('settlement:update')
  commit(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: CommitRevisionDto, @Req() r: Request) {
    return this.svc.commitRevision(u, id, dto, ctx(r));
  }

  // ── Entries ──
  @Get('entries') @RequirePermissions('settlement:read')
  listEntries(@CurrentUser() u: RequestUser, @Query() q: EntryQueryDto) { return this.svc.listEntries(u, q); }

  @Post('entries') @RequirePermissions('settlement:create')
  createEntry(@CurrentUser() u: RequestUser, @Body() dto: CreateEntryDto, @Req() r: Request) { return this.svc.createEntry(u, dto, ctx(r)); }

  @Get('entries/:id') @RequirePermissions('settlement:read')
  getEntry(@Param('id') id: string, @CurrentUser() u: RequestUser) { return this.svc.getEntry(u, id); }

  @Patch('entries/:id') @RequirePermissions('settlement:update')
  updateEntry(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: UpdateEntryDto, @Req() r: Request) {
    return this.svc.updateEntry(u, id, dto, ctx(r));
  }

  @Post('entries/:id/cancel') @RequirePermissions('settlement:update')
  cancelEntry(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: ReasonDto, @Req() r: Request) {
    return this.svc.cancelEntry(u, id, dto, ctx(r));
  }

  @Post('entries/:id/refund') @RequirePermissions('settlement:create')
  refund(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: RefundDto, @Req() r: Request) {
    return this.svc.refundDeposit(u, id, dto, ctx(r));
  }

  @Post('entries/:id/allocations') @RequirePermissions('settlement:update')
  addAllocation(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: AllocationDto, @Req() r: Request) {
    return this.svc.addAllocation(u, id, dto, ctx(r));
  }

  @Post('offsets') @RequirePermissions('settlement:update')
  offset(@CurrentUser() u: RequestUser, @Body() dto: OffsetDto, @Req() r: Request) { return this.svc.offset(u, dto, ctx(r)); }

  @Post('allocations/:id/void') @RequirePermissions('settlement:update')
  voidAllocation(@Param('id') id: string, @CurrentUser() u: RequestUser, @Body() dto: ReasonDto, @Req() r: Request) {
    return this.svc.voidAllocation(u, id, dto, ctx(r));
  }

  // ── Party balances ──
  @Get('parties') @RequirePermissions('settlement:read')
  parties(@CurrentUser() u: RequestUser) { return this.svc.partyBalances(u); }

  @Get('parties/:id') @RequirePermissions('settlement:read')
  partyStatement(@Param('id') id: string, @CurrentUser() u: RequestUser) { return this.svc.partyStatement(u, id); }
}
