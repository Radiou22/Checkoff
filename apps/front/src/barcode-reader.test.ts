import { BarcodeFormat, QRCodeWriter } from '@zxing/library';
import { afterEach, expect, it, vi } from 'vitest';

import { createBarcodeReader } from './barcode-reader.js';
import { productCode } from './product-code.js';

afterEach(() => {
  vi.restoreAllMocks();
});

it('décode une image QR dans le cadre produit et l’ignore en mode caisse', () => {
  const payload = 'https://id.gs1.org/01/03760123456789';
  const size = 112;
  const matrix = new QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, size, size, new Map());
  const drawImage = vi.fn();
  function getImageData(_x: number, _y: number, width: number, height: number) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const left = Math.floor((width - size) / 2);
    const top = Math.floor((height - size) / 2);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!matrix.get(x, y)) continue;

        const offset = ((y + top) * width + x + left) * 4;
        data.fill(0, offset, offset + 3);
      }
    }

    return { data };
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData,
  } as unknown as CanvasRenderingContext2D);

  const video = document.createElement('video');
  const read = createBarcodeReader(true);
  expect(read(video)).toBeNull();
  expect(drawImage).not.toHaveBeenCalled();

  Object.defineProperties(video, {
    readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
    videoHeight: { value: 200 },
    videoWidth: { value: 200 },
  });

  expect(read(video)).toBe(payload);
  expect(productCode(payload)).toBe('3760123456789');
  expect(drawImage).toHaveBeenCalledWith(video, 20, 20, 160, 160, 0, 0, 160, 160);
  expect(createBarcodeReader()(video)).toBeNull();
});

it.each([
  ['036000291452', '036000291452'],
  ['https://fr.openfoodfacts.org/produit/00012345/exemple', '00012345'],
  ['https://exemple.fr/01/00000000012345/10/lot', '00012345'],
  ['data:text/plain,00012345', null],
  ['https://exemple.fr/produit/00012345', null],
  ['sans GENCOD', null],
])('extrait le GENCOD de %s quand le contenu désigne un produit', (input, expected) => {
  expect(productCode(input)).toBe(expected);
});
