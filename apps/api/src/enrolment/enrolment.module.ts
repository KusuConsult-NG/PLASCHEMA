import { Global, Module } from '@nestjs/common';
import { PlaschemaEnrolmentService } from './enrolment.service';
import { RenewalReminderService } from './renewal-reminder.service';
import { EnrolmentController } from './enrolment.controller';
import { ProviderVerificationService } from './provider-verification.service';
import { ProviderVerificationController } from './provider-verification.controller';

@Global()
@Module({
  controllers: [EnrolmentController, ProviderVerificationController],
  providers: [PlaschemaEnrolmentService, RenewalReminderService, ProviderVerificationService],
  exports: [PlaschemaEnrolmentService, RenewalReminderService, ProviderVerificationService],
})
export class EnrolmentModule {}
