import { Body, Controller, Get, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';
import { Public } from './auth/decorators.js';
import { buildOpenApiDocument } from './openapi.js';

const createThingSchema = z.object({
  name: z.string().min(2),
  copies: z.number().int().positive(),
});

@Controller('things')
class ThingsController {
  @Public()
  @Get()
  list(): string[] {
    return [];
  }

  @Post()
  create(
    @Body({ schema: createThingSchema })
    body: z.infer<typeof createThingSchema>,
  ): typeof body {
    return body;
  }
}

describe('documento OpenAPI', () => {
  let app: INestApplication;
  let doc: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ThingsController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    doc = buildOpenApiDocument(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('declara el token Bearer y lo exige por defecto', () => {
    expect(doc.components?.securitySchemes?.bearer).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    expect(doc.security).toEqual([{ bearer: [] }]);
  });

  it('las rutas @Public() no piden token', () => {
    expect(doc.paths['/things']?.get?.security).toEqual([{}]);
    expect(doc.paths['/things']?.post?.security).toBeUndefined();
  });

  it('el cuerpo sale del esquema Zod, con sus reglas', () => {
    const body = doc.paths['/things']?.post?.requestBody as {
      content: Record<string, { schema: Record<string, unknown> }>;
    };
    expect(body.content['application/json'].schema).toMatchObject({
      type: 'object',
      required: ['name', 'copies'],
      properties: {
        name: { type: 'string', minLength: 2 },
        copies: { type: 'integer' },
      },
    });
  });
});
