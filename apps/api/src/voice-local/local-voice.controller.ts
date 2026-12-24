import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { outgoingCalls } from '../telephony/outgoing-calls';
import { LocalVoiceService } from './local-voice.service';

/**
 * Called by Asterisk's CURL() on the same server, never by a browser. Plain
 * text replies because the dialplan reads them with CUT(): `ok <uuid>`,
 * `fallback <reason>`, `transfer <target>`, or an outcome word. Authenticated
 * by the shared LOCAL_VOICE_SECRET that only the API and the bridge's config hold.
 */
@SkipThrottle()
@Controller('api/voice-local')
export class LocalVoiceController {
  constructor(private readonly voice: LocalVoiceService) {}

  @Post('register')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async register(@Body() body: { secret?: string; from?: string; to?: string; testCall?: string }): Promise<string> {
    if (!this.voice.secretMatches(body?.secret)) throw new ForbiddenException('fallback bad-secret');
    // testCall: the deploy's own test call (post-deploy-call.ts), behind the same secret: kept nowhere.
    return this.voice.register(body?.from ?? '', body?.to ?? '', { testCall: body?.testCall === '1' });
  }

  @Get('outcome/:uuid')
  @Header('Content-Type', 'text/plain')
  outcome(@Param('uuid') uuid: string, @Query('secret') secret: string): string {
    if (!this.voice.secretMatches(secret)) throw new ForbiddenException('fallback bad-secret');
    return this.voice.outcomeOf(uuid);
  }

  /**
   * The bridge asks for an outgoing call (infra/sip-bridge/outgoing.sh, every
   * two seconds): `dial <uuid> <number>` or `none`.
   */
  @Post('outgoing/next')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  outgoingNext(@Body() body: { secret?: string; max?: string }): string {
    if (!this.voice.secretMatches(body?.secret)) throw new ForbiddenException('none bad-secret');
    return this.voice.nextOutgoing(Number(body?.max) || 0);
  }

  /** The outgoing call ended before it reached the voice line (no answer, engaged, refused), with Asterisk's reason. */
  @Post('outgoing/ended')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async outgoingEnded(@Body() body: { secret?: string; uuid?: string; reason?: string; sip?: string }): Promise<string> {
    if (!this.voice.secretMatches(body?.secret)) throw new ForbiddenException('bad-secret');
    await outgoingCalls.ended(String(body?.uuid ?? ''), String(body?.reason ?? ''), String(body?.sip ?? ''));
    return 'ok';
  }

  /** The waiting room reports each step (joined, admitted, abandoned, timeout, full). Always `ok`. */
  @Post('queue-event')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async queueEvent(@Body() body: { secret?: string; event?: string; ticket?: string; wait?: string; waiting?: string }): Promise<string> {
    if (!this.voice.secretMatches(body?.secret)) throw new ForbiddenException('bad-secret');
    return this.voice.queueEvent(body ?? {});
  }

  /**
   * A caller who could not be answered within the waiting room's limit:
   * `ok <reference>` once a callback request is in the agency's queue, or
   * `none <reason>` (withheld number, unknown dialled number) so the caller is
   * asked to call again instead of being promised a call that cannot happen.
   */
  @Post('queue-callback')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async queueCallback(@Body() body: { secret?: string; from?: string; to?: string }): Promise<string> {
    if (!this.voice.secretMatches(body?.secret)) throw new ForbiddenException('none bad-secret');
    return this.voice.queueCallback(body?.from ?? '', body?.to ?? '');
  }

  /**
   * Receives the full-call WAV recording (AI + any live human agent takeover)
   * uploaded by Asterisk's MixMonitor hangup handler on the same server.
   */
  @Post('recording/:uuid')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  async uploadRecording(
    @Param('uuid') uuid: string,
    @Query('secret') querySecret: string | undefined,
    @Headers('x-local-voice-secret') headerSecret: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
  ): Promise<string> {
    if (!this.voice.secretMatches(headerSecret || querySecret)) {
      throw new ForbiddenException('bad-secret');
    }
    const audio = await this.readAudioBuffer(req);
    if (!audio || audio.length === 0) {
      throw new BadRequestException('empty recording');
    }
    const ok = await this.voice.attachFullRecording(uuid, audio);
    return ok ? 'ok' : 'ignored';
  }

  private async readAudioBuffer(req: Request & { rawBody?: Buffer }): Promise<Buffer> {
    if (Buffer.isBuffer(req.body) && req.body.length > 0) return req.body;
    if (Buffer.isBuffer(req.rawBody) && req.rawBody.length > 0) return req.rawBody;
    if (req.readableEnded) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    let total = 0;
    const maxBytes = 60 * 1024 * 1024;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new BadRequestException('recording too large');
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }
}
