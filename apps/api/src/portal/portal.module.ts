import { Module } from '@nestjs/common';
import { PortalController } from './portal.controller';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [PaymentsModule],
  controllers: [PortalController],
})
export class PortalModule {}
