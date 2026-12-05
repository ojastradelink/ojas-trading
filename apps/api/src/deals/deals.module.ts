import { Module } from '@nestjs/common';
import { DealController } from './deals.controller';
import { SettlementModule } from '../settlement/settlement.module';
import { TradingModule } from '../trading/trading.module';
import { DealService } from './deals.service';

@Module({
  imports: [TradingModule, SettlementModule],
  controllers: [DealController],
  providers: [DealService],
})
export class DealsModule {}
