import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { InvalidImageError } from '../../domain/ports.js';
import { SharpCoverProcessor } from './sharp-cover-processor.js';

const processor = new SharpCoverProcessor();

/** Una foto de 400 × 800 px "tomada con el teléfono": EXIF con GPS y cámara, girada (orientación 6). */
const phonePhoto = () =>
  sharp({
    create: { width: 800, height: 400, channels: 3, background: '#8a3b12' },
  })
    .jpeg()
    // sharp maneja la orientación aparte: withExif ignora esa etiqueta.
    .withMetadata({ orientation: 6 })
    .withExif({
      IFD0: { Make: 'Telefono', Model: 'Modelo X' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '4/1 36/1 0/1' },
    })
    .toBuffer();

describe('procesar una portada', () => {
  it('quita todos los metadatos (GPS, cámara) y la convierte a WebP en dos tamaños', async () => {
    const original = await phonePhoto();
    const before = await sharp(original).metadata();
    expect(before.exif?.toString('latin1')).toContain('Modelo X');
    expect(before.orientation).toBe(6);

    const { thumb, detail } = await processor.process(original);

    for (const output of [thumb, detail]) {
      const meta = await sharp(output).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.icc).toBeUndefined();
    }
    expect((await sharp(thumb).metadata()).width).toBe(200);
  });

  it('endereza la foto según su orientación: 800 × 400 girada queda vertical', async () => {
    const { detail } = await processor.process(await phonePhoto());
    const meta = await sharp(detail).metadata();
    // 400 de ancho real (no se agranda) y más alta que ancha.
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(800);
  });

  it('no agranda imágenes más pequeñas que el tamaño de detalle', async () => {
    const small = await sharp({
      create: { width: 150, height: 220, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const { detail } = await processor.process(small);
    expect((await sharp(detail).metadata()).width).toBe(150);
  });

  it.each([
    ['un archivo que no es imagen', Buffer.from('%PDF-1.7 no soy una imagen')],
    ['un JPEG cortado a la mitad', 'truncated'],
  ])('rechaza %s', async (_name, input) => {
    const bytes =
      input === 'truncated'
        ? (await phonePhoto()).subarray(0, 300)
        : (input as Buffer);
    await expect(processor.process(bytes)).rejects.toBeInstanceOf(
      InvalidImageError,
    );
  });

  it('rechaza formatos fuera de JPG, PNG y WebP (por el contenido, no por el nombre)', async () => {
    const gif = await sharp({
      create: { width: 300, height: 300, channels: 3, background: '#fff' },
    })
      .gif()
      .toBuffer();
    await expect(processor.process(gif)).rejects.toThrow(/Formato no admitido/);
  });

  it('rechaza imágenes demasiado pequeñas', async () => {
    const tiny = await sharp({
      create: { width: 50, height: 80, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer();
    await expect(processor.process(tiny)).rejects.toThrow(/muy pequeña/);
  });

  it('rechaza una "bomba de descompresión" (dimensiones enormes declaradas)', async () => {
    const bomb = await sharp({
      create: { width: 8000, height: 8000, channels: 3, background: '#fff' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    await expect(processor.process(bomb)).rejects.toBeInstanceOf(
      InvalidImageError,
    );
  });
});
