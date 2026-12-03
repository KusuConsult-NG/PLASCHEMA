import { Global, Module } from '@nestjs/common';
import { EnrolmentModule } from '../enrolment/enrolment.module';
import {
  PaymentWebhookController,
  PaymentsController,
  PublicPaymentsController,
} from './payments.controller';
import { PaymentsService } from './payments.service';

@Global()
@Module({
  imports: [EnrolmentModule],
  controllers: [PaymentWebhookController, PaymentsController, PublicPaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
