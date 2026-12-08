import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  NotFoundException,
  RGBLuminanceSource,
} from '@zxing/library';

import { gencod, loyaltyBarcode } from '@checkoff/contracts';

export function createBarcodeReader(includeQr = false) {
  const formats = [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.ITF,
    BarcodeFormat.UPC_E,
  ];
  if (includeQr) formats.push(BarcodeFormat.QR_CODE);

  const reader = new MultiFormatReader();
  reader.setHints(new Map([[DecodeHintType.POSSIBLE_FORMATS, formats]]));

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Le navigateur ne permet pas de lire les images de la caméra.');

  return (video: HTMLVideoElement): null | string => {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return null;

    // Même cadrage que l’aperçu et même zone centrale que le guide affiché.
    const aspectRatio = includeQr ? 1 : 16 / 9;
    const previewWidth = Math.min(video.videoWidth, video.videoHeight * aspectRatio);
    const cropWidth = previewWidth * 0.8;
    const cropHeight = (previewWidth / aspectRatio) * (includeQr ? 0.8 : 0.6);
    const width = Math.min(960, Math.round(cropWidth));
    const height = Math.round((width * cropHeight) / cropWidth);

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    context.drawImage(
      video,
      (video.videoWidth - cropWidth) / 2,
      (video.videoHeight - cropHeight) / 2,
      cropWidth,
      cropHeight,
      0,
      0,
      width,
      height,
    );

    const { data } = context.getImageData(0, 0, width, height);
    // ZXing ignore l’alpha et donne le même poids au rouge et au bleu.
    const pixels = new Int32Array(data.buffer, data.byteOffset, width * height);
    const source = new RGBLuminanceSource(pixels, width, height);
    const bitmap = new BinaryBitmap(new HybridBinarizer(source));

    try {
      const code = reader.decodeWithState(bitmap).getText();
      return includeQr || gencod.safeParse(code).success || loyaltyBarcode.safeParse(code).success
        ? code
        : null;
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  };
}
