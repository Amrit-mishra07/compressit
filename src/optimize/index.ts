export { classifyContent, isNearNeutral } from './classify.ts';
export {
  extractInkMask,
  computeInkOverlap,
  type InkMask,
  type InkMaskOptions,
  type InkOverlapResult,
} from './inkMask.ts';
export {
  cleanSignature,
  type SignatureCleanupMeta,
  type SignatureCleanupResult,
} from './signature.ts';
export {
  clampCropRect,
  fitRectForAspect,
  checkUpscaleWarning,
  needsExplicitCrop,
  applyCrop,
  computeContainDimensions,
  padToDimensions,
} from './crop.ts';
export {
  QUALITY_PRESET_SSIM2,
  optimizeImage,
  runQualityOnlyBaseline,
  type OptimizeDeps,
  type OptimizeInput,
  type OptimizeOutput,
  type BaselineOptions,
  type BaselineResult,
} from './joint.ts';
export { processImage, type PipelineDeps } from './pipeline.ts';
