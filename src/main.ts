import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  // Shopify signs webhooks over the raw request body, so the unparsed bytes
  // must survive body parsing or the signature can never be reproduced.
  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors();

  const port = process.env.PORT || 3001;
  await app.listen(port);
  console.log(`Search service running on port ${port}`);
}
bootstrap();
