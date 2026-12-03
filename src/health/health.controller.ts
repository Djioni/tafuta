import { Controller, Get } from '@nestjs/common';

/**
 * Liveness for the Compose healthcheck and the deploy smoke test.
 * Deliberately touches nothing (no DB, no Pinecone): a Neon blip must not
 * make Docker restart a container that is otherwise serving fine.
 */
@Controller('health')
export class HealthController {
  @Get()
  check() {
    return { status: 'ok', uptime: Math.floor(process.uptime()) };
  }
}
