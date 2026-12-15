import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import {
  InvalidImageError,
  type CoverImageProcessor,
  type ProcessedCover,
} from '../../domain/ports.js';

/** Contra "bombas de descompresión": un PNG de pocos KB puede declarar 100.000 × 100.000 px. */
export const MAX_INPUT_PIXELS = 40_000_000;
export const MIN_SIDE_PX = 100;
export const COVER_WIDTHS = { thumb: 200, detail: 600 } as const;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

/**
 * Comprueba el formato por el contenido (no por el nombre ni por lo que dijo
 * el navegador), endereza la foto según su orientación y la reescribe a WebP.
 * sharp no copia metadatos al reescribir: sin GPS, cámara ni fecha.
 */
@Injectable()
export class SharpCoverProcessor implements CoverImageProcessor {
  async process(original: Buffer): Promise<ProcessedCover> {
    const meta = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS })
      .metadata()
      .catch(() => {
        throw new InvalidImageError('El archivo no es una imagen válida');
      });
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
      throw new InvalidImageError('Formato no admitido: usa JPG, PNG o WebP');
    }
    if ((meta.pages ?? 1) > 1) {
      throw new InvalidImageError('Las imágenes animadas no se admiten');
    }
    if ((meta.width ?? 0) < MIN_SIDE_PX || (meta.height ?? 0) < MIN_SIDE_PX) {
      throw new InvalidImageError(
        `La imagen es muy pequeña: mínimo ${MIN_SIDE_PX} × ${MIN_SIDE_PX} px`,
      );
    }
    try {
      const [thumb, detail] = await Promise.all([
        this.render(original, COVER_WIDTHS.thumb),
        this.render(original, COVER_WIDTHS.detail),
      ]);
      return { thumb, detail };
    } catch {
      // Cabecera válida pero datos dañados o cortados.
      throw new InvalidImageError('La imagen está dañada o incompleta');
    }
  }

  private render(original: Buffer, width: number): Promise<Buffer> {
    return sharp(original, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  }
}
