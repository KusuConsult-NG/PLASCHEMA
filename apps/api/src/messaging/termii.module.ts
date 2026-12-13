import { Global, Module } from '@nestjs/common';
import { TermiiService } from './termii.service';
import { TermiiController } from './termii.controller';

@Global()
@Module({
  controllers: [TermiiController],
  providers: [TermiiService],
  exports: [TermiiService],
})
export class TermiiModule {}
