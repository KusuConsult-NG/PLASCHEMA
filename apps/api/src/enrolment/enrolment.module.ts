import { Global, Module } from '@nestjs/common';
import { PlaschemaEnrolmentService } from './enrolment.service';

@Global()
@Module({
  providers: [PlaschemaEnrolmentService],
  exports: [PlaschemaEnrolmentService],
})
export class EnrolmentModule {}
