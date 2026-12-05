import { Module } from '@nestjs/common';
import { SettlementController } from './settlement.controller';
import { SettlementService } from './settlement.service';

@Module({
  controllers: [SettlementController],
  providers: [SettlementService],
  exports: [SettlementService], // deals keep chained contracts consistent through it
})
export class SettlementModule {}
