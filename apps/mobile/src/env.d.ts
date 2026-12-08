/// <reference types="vite/client" />

/**
 * Le type que le attachments.ts et le browserBand.ts du Mac attendent d'Electron (vérification des types seulement :
 * ils sont remplacés sur iOS).
 */
declare namespace Electron {
  interface NativeImage {
    isEmpty(): boolean;
    getSize(): { width: number; height: number };
    resize(options: { width?: number; height?: number; quality?: string }): NativeImage;
    toJPEG(quality: number): Buffer;
    addRepresentation(options: { scaleFactor?: number; buffer?: unknown }): void;
    setTemplateImage(option: boolean): void;
  }
}
