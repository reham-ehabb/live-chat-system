import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const origins = (process.env.CLIENT_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 4000);
  // One HTTP server: REST routes, the Socket.IO gateway and the SSE stream all live on it.
  await app.listen(port);

  const logger = new Logger('Bootstrap');
  logger.log(`Server running on http://localhost:${port}`);
  logger.log(`  WebSocket (Socket.IO): ws://localhost:${port}`);
  logger.log(`  SSE stats stream:      http://localhost:${port}/stats/stream?key=<ADMIN_KEY>`);
  logger.log(
    process.env.ADMIN_KEY
      ? 'Admin role: join with the ADMIN_KEY from .env ("I am an admin" on the join page) to kick/mute and open /admin'
      : 'WARNING: ADMIN_KEY is not set - nobody can be admin and the /admin dashboard is locked',
  );
}

bootstrap();
