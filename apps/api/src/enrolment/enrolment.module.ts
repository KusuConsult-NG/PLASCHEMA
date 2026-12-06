import { Global, Module } from '@nestjs/common';
import { PlaschemaEnrolmentService } from './enrolment.service';
import { RenewalReminderService } from './renewal-reminder.service';
import { EnrolmentController } from './enrolment.controller';

@Global()
@Module({
  controllers: [EnrolmentController],
  providers: [PlaschemaEnrolmentService, RenewalReminderService],
  exports: [PlaschemaEnrolmentService, RenewalReminderService],
})
export class EnrolmentModule {}
