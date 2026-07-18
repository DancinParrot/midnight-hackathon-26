import jsQR from 'jsqr'
import QRCode from 'qrcode'

export function createQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    width: 960,
    margin: 3,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#10231d',
      light: '#fffdf7',
    },
  })
}

export async function readQrFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Choose a PNG, JPG, or WebP image containing a QR code.')
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('QR image must be smaller than 8 MB.')
  }

  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) {
    bitmap.close()
    throw new Error('This browser cannot read the selected image.')
  }

  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const image = context.getImageData(0, 0, width, height)
  const result = jsQR(image.data, width, height, {
    inversionAttempts: 'attemptBoth',
  })
  if (result === null) {
    throw new Error('No readable QR code was found in this image.')
  }
  return result.data
}
