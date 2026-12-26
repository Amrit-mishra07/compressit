import type { ColorSpaceKind, DiagnosticCode, ErrorCode, QualityBand } from '../types';
import type { PdfDiagnosticCode, PdfEngineId, PdfErrorCode } from '../types/pdf';
import { formatBytes } from '../core/bytes';

export function formatTemplate(
  template: string,
  params?: Record<string, string | number | boolean>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const value = params[key];
    return value === undefined ? `{${key}}` : String(value);
  });
}

/**
 * Display helper reusing the single source-of-truth binary formatter (1 KB = 1024 bytes).
 */
export const formatBytesDisplay = formatBytes;

export const en = {
  brand: {
    name: 'compressit',
    tagline: 'Compressed on your device. Nothing is uploaded.',
  },
  nav: {
    skipToContent: 'Skip to main content',
    primaryLabel: 'Primary navigation',
    image: 'Image',
    pdf: 'PDF',
    themeLabel: 'Colour theme',
    themeSystem: 'Theme: system',
    themeLight: 'Theme: light',
    themeDark: 'Theme: dark',
    themeCycleHint: 'Switch between system, light, and dark colour themes.',
  },
  hero: {
    headline: 'Get your file under the limit',
    subhead: 'Compressed on your device. Nothing is uploaded.',
    pageTitleImage: 'compressit — Image compressor',
    pageTitlePdf: 'compressit — PDF tools',
  },
  presets: {
    presetHelp: 'A preset applies ready-made size, pixel, and format rules so you skip manual entry.',
    disclaimer: "Check your form's own limits",
    groupIbps: 'IBPS CRP PO/MT-XVI (2026)',
    groupGeneric: 'Common limits',
    verifiedNote: 'Official upload guide checked on {date}',
    officialGuideLink: 'Official upload guide (PDF)',
    noneOption: 'No rule (quality preset only)',
    noneOptionDesc: 'Compress using your quality setting without size or pixel limits.',
    customOption: 'Custom rule',
    customOptionDesc: 'Enter your own KB range, dimensions, format, and background colour.',
    selectorLabel: 'Form preset',
    clearRule: 'Clear rule',
    pasteHeading: 'Paste the requirement',
    pasteLabel: 'Paste limit text from your form notification',
    pastePlaceholder: 'Example: JPG, 200×230 px, 20–50 KB, 200 DPI, white background',
    parseButton: 'Read requirement',
    confirmTitle: 'Confirm parsed rule',
    confirmBody: 'Review every field before applying it.',
    confirmApply: 'Apply this rule',
    confirmDiscard: 'Discard',
    matchedLabel: 'Detected clauses',
    unparsedLabel: 'Could not read automatically',
    parsedNoMatch: 'No size, dimension, or format limits were found in that text.',
    quickTargetsLabel: 'Quick maximum size',
    quickCustom: 'Custom',
    customLegend: 'Custom rule limits',
    minKbLabel: 'Minimum size (KB)',
    maxKbLabel: 'Maximum size (KB)',
    dimModeLabel: 'Dimension unit',
    dimModeNone: 'Keep original size',
    dimModeNoneDesc: 'Leave image width and height unchanged.',
    dimModePx: 'Pixels (px)',
    dimModePxDesc: 'Set exact pixel width and height required by online forms.',
    dimModeCm: 'Centimetres and DPI',
    dimModeCmDesc: 'Enter print size in cm; converted to pixels using DPI.',
    widthPxLabel: 'Width (px)',
    heightPxLabel: 'Height (px)',
    widthCmLabel: 'Width (cm)',
    heightCmLabel: 'Height (cm)',
    dpiLabel: 'DPI',
    computedPxHint: 'Converts to {width}×{height} px at {dpi} DPI.',
    formatsLegend: 'Allowed formats',
    grayscaleLabel: 'Grayscale only',
    backgroundLabel: 'Background colour (hex)',
    applyCustomButton: 'Use custom rule',
    activeSummary: 'Active limit: {summary}',
    kbSafetyNote: 'Safety window: {min}–{max} bytes (1 KB display = 1024 B).',
    kbSafetyMaxOnly: 'Safety ceiling: {max} bytes (1 KB display = 1024 B).',
    groups: {
      'presetGroup.ibps': 'IBPS CRP PO/MT-XVI (2026)',
      'presetGroup.generic': 'Common limits',
    } as Record<string, string>,
    labels: {
      'ibps.photo': 'IBPS photograph (200×230 px, 20–50 KB)',
      'ibps.signature': 'IBPS signature (140×60 px, 10–20 KB)',
      'ibps.thumb': 'IBPS left thumb impression (240×240 px, 20–50 KB)',
      'ibps.declaration': 'IBPS handwritten declaration (800×400 px, 50–100 KB)',
      'generic.photo': 'Form photo under 100 KB',
      'generic.signature': 'Signature under 20 KB',
      'generic.email': 'Email image under 1 MB',
    } as Record<string, string>,
    descriptions: {
      'ibps.photo': 'Colour photo, JPG, 200×230 px, 20–50 KB, 200 DPI; never binarised.',
      'ibps.signature': 'Ink signature, JPG, 140×60 px, 10–20 KB, 200 DPI; cleanup supported.',
      'ibps.thumb': 'JPG, 240×240 px, 20–50 KB, 200 DPI; keeps ridge detail, never binarised.',
      'ibps.declaration': 'Handwritten text, JPG, 800×400 px, 50–100 KB, 200 DPI; cleanup supported.',
      'generic.photo': 'Colour JPG under 100 KB, no fixed dimensions; never binarised.',
      'generic.signature': 'JPG under 20 KB, no fixed dimensions; cleanup supported.',
      'generic.email': 'JPG, PNG, or WebP under 1 MB; no fixed dimensions.',
    } as Record<string, string>,
  },
  dropzone: {
    title: 'Drop images here, or pick files',
    activeTitle: 'Release to add files',
    formatsHint: 'Supports JPG, PNG, WebP, and HEIC. PDF files can be checked for locks.',
    pasteHint: 'You can also paste an image from the clipboard.',
    batchLimit: 'Up to {max} files at a time ({mode}).',
    batchModeDesktop: 'desktop limit',
    batchModeMobile: 'mobile limit',
    pickFilesButton: 'Choose files',
    cameraButton: 'Take photo',
    inputLabel: 'Choose image files or a PDF to check',
    cameraInputLabel: 'Take a photo using the device camera',
    disabledHint: 'Waiting for the current task to finish.',
  },
  gauge: {
    ariaLabel: 'File size relative to upload limit',
    fitsUnder: 'Fits under {max}',
    fitsRange: 'Fits {min}–{max}',
    overBy: 'Over by {diff}',
    underMinBy: 'Under minimum by {diff}',
    waitingForFile: 'Limit: under {max}',
    waitingForRange: 'Limit: {min}–{max}',
    originalLabel: 'Before: {size}',
    outputLabel: 'Now: {size}',
    minMarker: 'Min {min}',
    maxMarker: 'Max {max}',
    emptyState: 'Add a file to measure it against this limit.',
  },
  qualityBand: {
    lossless: 'lossless',
    'looks-identical': 'looks identical',
    'very-close': 'very close',
    'visibly-softer': 'visibly softer',
    'heavily-compressed': 'heavily compressed',
  } satisfies Record<QualityBand, string>,
  compare: {
    dialogTitle: 'Compare before and after',
    inlineLabel: 'Before and after image comparison',
    close: 'Close',
    beforeLabel: 'Original',
    afterLabel: 'Compressed',
    sliderLabel: 'Comparison divider position',
    sliderValueText: '{percent}% compressed image visible',
    zoomGroupLabel: 'Zoom level',
    zoom1x: '1x',
    zoom2x: '2x',
    zoom4x: '4x',
    zoomOutLabel: 'Zoom out',
    zoomInLabel: 'Zoom in',
    panHint: 'Scroll or drag inside the frame when zoomed in.',
    sizeChange: '{before} to {after}',
    qualityLabel: 'Visual quality: {band}',
    qualityUnavailable: 'Visual quality score unavailable in this browser.',
    altBefore: 'Original image before compression',
    altAfter: 'Compressed image after processing',
    dimensions: '{width}×{height} px',
  },
  crop: {
    dialogTitle: 'Crop photograph',
    description:
      'Adjust the frame to match the required aspect ratio. Images are never silently centre-cropped.',
    guideToggle: 'Show head position guide',
    guideLabel: 'Head and shoulders guide overlay',
    frameAlt: 'Source image for cropping',
    moveHandleLabel: 'Move crop frame. Use arrow keys to nudge; hold Shift for larger steps.',
    resizeHandleLabel:
      'Resize crop frame from {corner}. Use arrow keys to adjust; hold Shift for larger steps.',
    cornerNw: 'top-left corner',
    cornerNe: 'top-right corner',
    cornerSw: 'bottom-left corner',
    cornerSe: 'bottom-right corner',
    coordsLegend: 'Crop coordinates (source pixels)',
    xLabel: 'Left (X)',
    yLabel: 'Top (Y)',
    widthLabel: 'Width',
    heightLabel: 'Height',
    nudgeLegend: 'Move crop frame',
    nudgeUp: 'Move up',
    nudgeDown: 'Move down',
    nudgeLeft: 'Move left',
    nudgeRight: 'Move right',
    reset: 'Reset crop',
    apply: 'Apply crop',
    cancel: 'Cancel',
    upscaleWarningTitle: 'Selected area is smaller than the target size',
    upscaleWarningBody:
      'Cropped region is {cropW}×{cropH} px, which is smaller than {targetW}×{targetH} px. Enlarging it can make the photo blurry.',
    announcedMoved: 'Crop moved to left {x} px, top {y} px.',
    announcedResized: 'Crop resized to {width} by {height} px.',
    announcedReset: 'Crop reset to the largest matching frame.',
    announcedCanceled: 'Crop cancelled. No changes applied.',
    announcedApplied: 'Crop applied: {width} by {height} px.',
    discardConfirm: 'Discard your unsaved crop adjustments?',
  },
  cleanup: {
    dialogTitle: 'Clean up signature or declaration',
    description:
      'Flatten uneven paper lighting, straighten slight tilt, and crop around the ink strokes.',
    blockedTitle: 'Threshold cleanup is turned off for this image type',
    blockedBody:
      'Thumb impressions and photographs must never be binarised into black and white because ridge detail and facial tones would be lost. Cancel to keep natural grayscale or colour tones.',
    optionsLegend: 'Cleanup steps',
    flattenLighting: 'Flatten uneven lighting and shadows',
    deskew: 'Straighten slight tilt (deskew)',
    cropToInk: 'Crop tightly around the ink',
    marginLabel: 'Outer margin (px)',
    previewBefore: 'Original scan',
    previewAfter: 'Cleaned preview',
    previewPending: 'Updating preview on your device',
    previewEmpty: 'Preview appears here when available.',
    inkRatioLabel: 'Detected ink area: {percent}%',
    apply: 'Apply cleanup',
    cancel: 'Cancel',
    close: 'Close',
    announcedUpdated: 'Cleanup preview updated.',
    announcedBlocked: 'Cleanup is unavailable for thumb impressions and photographs.',
    previewAltBefore: 'Original scan before cleanup',
    previewAltAfter: 'Preview after lighting cleanup and crop',
  },
  diagnostics: {
    'format-mismatch':
      'The file contents ({detected}) do not match its extension (.{declared}). Re-save or rename it so upload portals accept it.',
    'format-unsupported':
      'This file format ({detected}) is not supported for compression yet. Convert it to JPG, PNG, or WebP first.',
    'format-not-allowed':
      'This rule expects {allowed}, so the output will be converted from {detected}.',
    'animated-apng':
      'This is an animated PNG (APNG). Compressing it keeps only the first frame.',
    'animated-webp':
      'This is an animated WebP. Compressing it keeps only the first frame.',
    'cmyk-jpeg':
      'This JPEG uses CMYK print colours. It will be converted to standard sRGB so browsers and forms display it accurately.',
    'png-16bit':
      'This PNG uses 16-bit colour depth. Converting to 8-bit sRGB reduces file size for upload limits.',
    'progressive-jpeg':
      'This JPEG is saved as progressive. Some older upload portals reject progressive JPEGs; compressit writes baseline sequential JPEGs.',
    'exif-rotated':
      'This image has camera rotation metadata (orientation {orientation}). The rotation will be applied to the pixels once so it stays upright after stripping metadata.',
    'wide-gamut-icc':
      'This image uses a wide-gamut colour profile ({profile}). Converting to sRGB keeps colours consistent across portals.',
    'icc-conversion-approx':
      'The embedded colour profile ({profile}) could not be converted with an exact matrix, so an approximate sRGB conversion was applied.',
    'has-transparency':
      'This image contains transparent pixels. Formats like JPG do not support transparency.',
    'transparent-white-fill':
      'Transparent areas were filled with a solid background colour ({background}) before encoding.',
    'risky-filename':
      'The filename may be rejected by strict portals because of spaces, special characters, length, or non-ASCII letters.',
    'filename-pattern-mismatch':
      'The filename does not match the required pattern ({pattern}). Rename it before uploading.',
    'filename-ascii-renamed':
      'Output renamed to a safe ASCII filename: {safeName}.',
    'pdf-locked':
      'This PDF is password-protected or encrypted. Unlock it before trying to check or compress it.',
    'pdf-encrypted-notice':
      'Encryption markers were detected in this PDF. Remove the password lock with your PDF viewer before uploading if the form rejects locked files.',
    'pdf-stage2-notice':
      'Open the PDF page to compress PDFs. You can check whether a PDF is locked or encrypted right here.',
    'zero-byte':
      'This file is empty (0 bytes). Re-select or re-download the original file and try again.',
    'truncated-file':
      'This file appears cut off before the end marker. Re-save or download it again before compressing.',
    'corrupt-header':
      'The file header could not be parsed cleanly. Try exporting a fresh copy from your photo app.',
    'exceeds-input-cap':
      'This image exceeds the maximum supported resolution ({width}×{height} px). Resize it slightly in your photo app first.',
    'exceeds-canvas-cap':
      'This large image exceeds the safe browser canvas limit, so it is being decoded and resized using WebAssembly instead.',
    'upscale-warning':
      'The cropped or source image is smaller than the target dimensions ({targetW}×{targetH} px) and was enlarged, which may soften fine details.',
    'aspect-crop-required':
      'The image proportions do not match {targetW}×{targetH} px. Open Crop to choose the framing yourself, or switch fit mode to pad or contain.',
    'thumb-binarize-blocked':
      'Black-and-white threshold cleanup is blocked for thumb impressions and photographs to preserve ridge and facial detail.',
    'rule-kb-window-conflict':
      'The minimum size ({minBytes} bytes) is larger than the maximum size ({maxBytes} bytes) once KB unit differences (1000 vs 1024) are applied. Review the rule limits.',
    'rule-dimension-order-ambiguous':
      'This text may list height before width. Double-check which side is width and which is height against your form instructions.',
    'size-below-min':
      'Output size ({size}) is below the required minimum ({min}).',
    'size-above-max':
      'Output size ({size}) is still above the limit ({max}). Try smaller dimensions, crop tighter, or switch format.',
    'dimension-mismatch':
      'Image dimensions ({width}×{height} px) do not match the rule requirement ({targetW}×{targetH} px).',
    'dpi-written':
      'Resolution metadata written as {dpi} DPI.',
    'dpi-unsupported-webp':
      'WebP does not carry standard DPI metadata headers in this build. Use JPG or PNG if a portal checks DPI.',
    'canvas-noise-detected':
      'Your browser appears to add noise to canvas pixel reads (privacy protection). Pixel decoding switched automatically to WebAssembly.',
    'heic-fallback-used':
      'HEIC was decoded using the browser compatibility fallback.',
    'android-cloud-hint':
      'If this file came from Google Photos or a cloud drive, save a local copy on your device and select it again.',
    'cloud-file-hint':
      'Cloud-only files sometimes return empty bytes in mobile browsers. Download the file to your device storage first.',
    'batch-limit-exceeded':
      'Only the first {max} files were queued because of the batch safety limit on this device.',
    'com-padding-applied':
      'Added {bytes} bytes of harmless JPEG comment padding before image data to satisfy the minimum file size.',
    'already-fits-stripped':
      'This file already fit under the limit, so only metadata was stripped to keep full quality.',
    'larger-original-kept':
      'Re-encoding did not shrink this file below the original, so the original pixels were kept.',
    'format-conversion-larger':
      'Converting to {format} increased the file size compared with the original.',
    'baseline-used':
      'Plain quality compression achieved a better result than resizing, so the original dimensions were kept.',
  } satisfies Record<DiagnosticCode, string>,
  errors: {
    'zero-byte': 'This file is empty (0 bytes). Select a saved copy with actual image data.',
    'corrupt-file': 'This file is damaged or not a valid image. Export a fresh copy and try again.',
    'truncated-file': 'This file ended unexpectedly before the end marker. Re-download it and try again.',
    'unsupported-format': 'This format is not supported yet. Convert it to JPG, PNG, or WebP and retry.',
    'exceeds-input-cap': 'This image exceeds the maximum pixel limit supported on this device. Shrink it first and retry.',
    'decode-failed': 'The image could not be decoded. Check that it opens in your viewer and try again.',
    'encode-failed': 'Encoding failed on this device. Try another output format or smaller dimensions.',
    'wasm-load-failed': 'A required local compression module failed to load. Refresh the page and try again.',
    'android-cloud-read': 'Your browser could not read this cloud-backed file. Save it locally on your phone and pick it again.',
    'out-of-memory': 'This device ran low on memory while processing the image. Close other tabs or process fewer files at once.',
    'impossible-rule': 'No valid image could meet both the required size and dimensions at the same time. Check the rule values.',
    cancelled: 'Processing was cancelled.',
    'internal-error': 'Something went wrong while processing this file. Try again or pick another format.',
  } satisfies Record<ErrorCode, string>,
  pdf: {
    pageTitle: 'Compress your PDF under the limit',
    badge: 'On-device PDF',
    body: 'Analysed and compressed on your device. Nothing is uploaded.',
    checkTitle: 'Check a PDF right now',
    checkBody:
      'You can already inspect a PDF on the Image page to see whether it is locked or encrypted before uploading it to a portal.',
    openImageAction: 'Open image tools',
    statusNote: 'Analysed and compressed on your device. Nothing is uploaded.',
    engines: {
      'lossless-cleanup': 'Lossless cleanup',
      'surgical-images': 'Image-only compression',
      ghostscript: 'Full PDF engine (Ghostscript)',
      'mrc-scan': 'Scanned document optimiser (MRC)',
      'rasterize-smallest': 'Smallest mode (rasterised pages)',
      original: 'Original file kept',
    } satisfies Record<PdfEngineId | 'original', string>,
    dropzone: {
      title: 'Drop a PDF here, or pick a file',
      activeTitle: 'Release to add this PDF',
      formatsHint: 'Accepts one PDF file at a time (.pdf). Everything runs on your device.',
      pickFileButton: 'Choose PDF',
      replaceFileButton: 'Choose another PDF',
      inputLabel: 'Choose a PDF file to analyse and compress',
      sizeCapLabel: 'File limit: up to {max} on {mode}.',
      modeMobile: 'mobile',
      modeDesktop: 'desktop',
      selectedLabel: 'Selected: {name} ({size})',
      disabledHint: 'Waiting for the current PDF task to finish.',
    },
    target: {
      heading: 'Target file size',
      presetsLabel: 'Quick PDF limits',
      customButton: 'Custom',
      noLimitButton: 'No limit',
      noLimitNote: 'No hard byte limit selected. compressit will optimise gently using the chosen quality preset.',
      rangeToggle: 'Use a min–max range',
      minKbLabel: 'Minimum size (KB)',
      maxKbLabel: 'Maximum size (KB)',
      maxMbLabel: 'Maximum size (MB)',
      safetyCeiling: 'Safety ceiling: {maxBytes} bytes (1 KB = 1,000 B decimal limit).',
      safetyWindow: 'Safety window: {minBytes}–{maxBytes} bytes (minimum uses 1,024 B/KB; maximum uses 1,000 B/KB).',
      conflictWarning:
        'The minimum ({minBytes} bytes) is larger than the maximum ({maxBytes} bytes) once binary and decimal KB limits are applied. Lower the minimum or raise the maximum.',
      activeSummaryMax: 'Target: under {max}',
      activeSummaryRange: 'Target: {min}–{max}',
      activeSummaryNone: 'Target: gentle compression (no fixed limit)',
    },
    analysis: {
      heading: 'What is inside this PDF',
      versionLabel: 'PDF {version}',
      pagesLabel: 'Pages',
      pageCountSingle: '1 page',
      pageCountPlural: '{count} pages',
      giantPagesNote: '{count} large-format sheet(s) over 24 in',
      docClassLabel: 'Document type',
      docClassScan: 'Scanned pages',
      docClassMixed: 'Mixed (scans and text)',
      docClassDigital: 'Digital text and graphics',
      docClassEmpty: 'No readable page content',
      textLabel: 'Text layer',
      textPresent: 'Selectable text on {pages} page(s) ({chars} characters)',
      textInvisibleOcr: 'Includes invisible OCR text layer',
      textDevanagari: 'Devanagari script detected',
      textAbsent: 'No selectable text layer',
      formsLabel: 'Forms',
      formsNone: 'No fillable forms',
      formsAcroform: 'Fillable AcroForm ({count} field(s))',
      formsXfa: 'XFA form ({count} field(s))',
      formsBoth: 'AcroForm and XFA ({count} field(s))',
      formsSignatureFields: 'Includes signature field(s)',
      signaturesLabel: 'Digital signatures',
      signaturesNone: 'No digital signatures',
      signaturesPresent: '{count} digital signature(s) found',
      attachmentsLabel: 'Attachments',
      attachmentsNone: 'No embedded files',
      attachmentsPresent: '{count} embedded file(s)',
      attachmentsPortfolio: 'PDF portfolio with {count} embedded file(s)',
      encryptionLabel: 'Protection',
      encryptionNone: 'Not password-protected',
      encryptionOpenPassword: 'Open password required',
      encryptionRestrictionsOnly: 'Editing restrictions only (not corrupt)',
      encryptionUnknown: 'Unknown protection markers',
      xrefRecoveredTitle: 'Damaged file index recovered',
      xrefRecoveredBody:
        'The PDF xref index table was damaged, and compressit rebuilt it on your device so the file could be inspected. Check page counts and previews carefully before submitting.',
      floorTitle: 'Non-shrinkable parts already exceed the target',
      floorBody:
        'Fonts, vectors, kept images, or attachments total about {floor}, which is {gap} over your {target} limit. Main contributors: {factors}.',
      floorBodyNoTarget:
        'Non-shrinkable parts (fonts, vectors, kept images, or attachments) total about {floor}.',
      floorAttachmentsHint: 'Allowing attachments to be dropped would remove {size} from this floor.',
      floorFactors: {
        fonts: 'embedded fonts',
        'vectors-or-other': 'text, vectors, and page structure',
        attachments: 'embedded attachments',
        'passthrough-images': 'images kept as-is (CMYK, JPX, JBIG2, or masked)',
      },
      breakdownHeading: 'Size breakdown ({total})',
      breakdownAria:
        'PDF size breakdown: {summary}',
      segCompressibleImages: 'Images (compressible)',
      segPassthroughImages: 'Images (kept as-is)',
      segFonts: 'Fonts',
      segAttachments: 'Attachments',
      segOther: 'Other (text, vectors, structure)',
      imageStatsNote: '{total} image(s) total · {unique} unique · {shared} reused · {smask} transparency mask pair(s)',
      valueWithPercent: '{size} ({percent}%)',
    },
    guards: {
      heading: 'Safety checks and permissions',
      openPasswordTitle: 'Enter password to unlock this PDF',
      openPasswordBody:
        'This PDF needs a password to open. It is asked on your device, never stored or sent anywhere. The compressed output will be unlocked.',
      openPasswordLabel: 'PDF open password',
      openPasswordPlaceholder: 'Enter password',
      unlockButton: 'Unlock on device',
      unlockingButton: 'Unlocking',
      unlockedOutputNote: 'The compressed output will be unlocked so upload portals can open it.',
      wrongPasswordError: 'That password did not unlock the PDF. Check spelling and capitalisation, then try again.',
      restrictionsTitle: 'Restrictions only — this PDF is not corrupt',
      restrictionsBody:
        'This PDF opens without a password, but the creator added permission flags. It is not damaged or corrupt. You can optionally enter an owner password to clear those flags before compressing.',
      ownerPasswordLabel: 'Owner password (optional)',
      permPrint: 'Printing',
      permCopy: 'Copying text',
      permModify: 'Editing',
      permAnnotate: 'Annotations',
      permAllowed: 'allowed',
      permRestricted: 'restricted',
      signedTitle: 'This PDF is digitally signed',
      signedBody:
        'Any change to a signed PDF breaks its cryptographic signature. If the portal verifies signatures, ask the issuer for a smaller copy instead of compressing it.',
      confirmBreakSignatures: 'I understand compressing will break digital signatures in this copy',
      formsTitle: 'This PDF contains fillable forms',
      formsBody:
        'Forms are never flattened silently. Leave this unchecked to preserve interactive fields, or allow flattening only if the portal accepts a static copy.',
      xfaExtraBody:
        'XFA dynamic forms are especially fragile and may lose interactive layout if rewritten.',
      allowFlattenForms: 'Allow flattening fillable or XFA forms if needed',
      attachmentsTitle: 'This PDF contains embedded attachments',
      attachmentsBody:
        'Embedded files ({count}) are never dropped silently. Check the box only if you do not need those attachments in the compressed copy.',
      attachmentsPortfolioExtra: 'This file is a PDF portfolio containing bundled documents.',
      allowDropAttachments: 'Allow dropping embedded attachments to save space',
      gsLabel: 'Allow one-time PDF engine download if needed (~15 MB)',
      gsHint:
        'Only fetched if the faster on-device engines cannot meet your limit. Stored in your browser cache for reuse.',
      compressButton: 'Compress PDF',
      compressHintProtected:
        'Unchecked safety boxes stay protected where possible; engines that would change those items will be skipped.',
      compressHintSigned: 'Tick the digital signature confirmation box above before compressing.',
      compressHintLocked: 'Unlock the PDF above before compressing.',
    },
    progress: {
      heading: 'Working on your device',
      stageAnalyzing: 'Inspecting PDF structure',
      stageOptimising: 'Optimising PDF',
      stageGsDownload: 'Getting the PDF engine (one time)',
      stageVerifying: 'Checking every page for accuracy',
      stagePackaging: 'Finishing PDF',
      phasePreparing: 'Preparing',
      phaseRunning: 'Processing',
      phaseEncoding: 'Writing PDF',
      engineLabel: 'Active engine: {engine}',
      pageProgress: 'Page {page} of {total}',
      downloadTitle: 'Getting the PDF engine (one time)',
      downloadCached: 'Loaded from device cache',
      downloadProgress: '{loaded} of {total}',
      downloadStarting: 'Preparing download',
      bestSoFar: 'Best verified size so far: {size}',
      cancelButton: 'Cancel',
      cancellingButton: 'Cancelling',
    },
    result: {
      heading: 'Compression result',
      sizeBeforeAfter: '{before} to {after}',
      savedPercent: '{percent}% smaller',
      grewPercent: '{percent}% larger',
      sameSize: 'Same size',
      engineLabel: 'Engine used: {engine}',
      qualityLabel: 'Visual quality: {band}',
      qualityUnavailable: 'Page-by-page quality score unavailable in this browser.',
      targetMissedTitle: 'Still over your limit by {gap}',
      targetMissedBody:
        'This was the smallest verified copy produced without breaking your safety settings. Try a higher limit, split the PDF into smaller files, or use smallest rasterised mode below if selectable text is not required.',
      capabilitiesHeading: 'What was kept',
      capTextKept: 'Selectable text layer kept',
      capTextLost: 'Selectable text layer not preserved (pages were rasterised)',
      capFormsKept: 'Fillable forms kept',
      capFormsFlattened: 'Fillable forms flattened',
      capLinksKept: 'Links and bookmarks kept',
      capLinksLost: 'Links and bookmarks may not be preserved',
      capUnlocked: 'Output PDF is unlocked (password removed)',
      capAttachmentsDropped: 'Embedded attachments were dropped',
      capGsUsed: 'Used the full PDF engine (Ghostscript)',
      capGsCached: 'Full PDF engine loaded from device cache',
      capRasterised: 'Pages converted to images (smallest mode)',
      compareHeading: 'Page comparison',
      comparePageLabel: 'Page to compare',
      comparePageOption: 'Page {page} of {total}',
      compareButton: 'Compare pages',
      compareLoading: 'Rendering page preview on your device',
      compareDialogTitle: 'Compare page {page} of {total}',
      downloadButton: 'Download PDF',
      shareButton: 'Share PDF',
      resetButton: 'Choose another PDF',
      attemptsSummary: 'How engines performed ({count} attempt(s))',
      attemptsColEngine: 'Engine',
      attemptsColSize: 'Output size',
      attemptsColStatus: 'Result',
      attemptsColNotes: 'Reason / details',
      attemptAccepted: 'Chosen',
      attemptRejected: 'Not used',
      attemptSkipped: 'Skipped',
      attemptNoOutput: 'No output',
      attemptStatImages: '{replaced} of {total} image(s) compressed',
      attemptStatDeduped: '{count} duplicate image(s) merged',
      attemptStatDpi: '{dpi} DPI',
      attemptStatMrc: '{count} page(s) optimised with MRC',
      rasteriseHeading: 'Make it smallest (rasterise)',
      rasteriseCollapsedSummary: 'Need an even smaller file? (Smallest rasterised mode)',
      rasteriseWarning:
        'This converts every page into a flat image. Text will no longer be selectable, searchable, or copyable, fillable forms will be flattened, and links or bookmarks will be removed.',
      rasteriseConfirm: 'I understand text will no longer be selectable and forms will be flattened',
      rasteriseButton: 'Make it smallest (rasterise)',
      extraNotesHeading: 'Notes',
    },
    diagnostics: {
      'pdf-exceeds-size-cap':
        'This PDF exceeds the recommended size limit for this device. Try splitting it or running on a desktop browser.',
      'pdf-irreducible-floor':
        'Non-shrinkable parts (fonts, vectors, kept images, or attachments) already exceed the target size.',
      'pdf-kb-window-conflict':
        'The minimum KB limit exceeds the maximum KB limit once binary (1,024 B) and decimal (1,000 B) unit safety bounds are applied.',
      'pdf-signed-warning':
        'This PDF contains digital signatures. Any modification breaks the signature; request a smaller copy from the issuer if signatures must stay valid.',
      'pdf-open-password-required':
        'An open password is required to inspect or compress this PDF. It is used only on your device and never stored; the output will be unlocked.',
      'pdf-wrong-password':
        'The password entered did not open this PDF. Check it and try again.',
      'pdf-unlocked-output':
        'The password lock was removed during processing, so the output PDF is unlocked.',
      'pdf-restrictions-only':
        'This PDF has editing or printing restrictions only — it is not corrupt.',
      'pdf-forms-preserved':
        'Interactive form fields detected.',
      'pdf-forms-flatten-warning':
        'Fillable forms are present. They are never flattened silently; confirm first if flattening is acceptable.',
      'pdf-xfa-warning':
        'This PDF uses XFA forms, which may lose layout or interactivity if rewritten or flattened.',
      'pdf-attachments-warning':
        'Embedded attachments or portfolio files were found. They are never dropped silently.',
      'pdf-attachments-dropped':
        'Embedded attachments were dropped as permitted to reduce file size.',
      'pdf-xref-recovered':
        'A damaged PDF index table (xref) was recovered on your device. Review pages carefully before uploading.',
      'pdf-canvas-noise-detected':
        'Your browser appears to add privacy noise to canvas reads, so verification switched to safer comparisons.',
      'pdf-gs-download-failed':
        'The optional PDF engine could not be downloaded, so compressit used the built-in engines instead.',
      'pdf-gs-skipped-forms':
        'Full PDF engine skipped to protect fillable forms.',
      'pdf-gs-skipped-signatures':
        'Full PDF engine skipped to avoid breaking digital signatures.',
      'pdf-gs-skipped-attachments':
        'Full PDF engine skipped to keep embedded attachments intact.',
      'pdf-mrc-skipped-photo':
        'Scanned document optimiser skipped because this page looks like a continuous-tone photograph.',
      'pdf-rasterize-warning':
        'Rasterised smallest mode converts every page to an image: text is no longer selectable and forms are flattened.',
      'pdf-target-missed':
        'The compressed PDF could not reach the target size without violating your safety settings.',
      'pdf-already-fits':
        'This PDF already fits under your target size, so only safe cleanup was considered.',
      'pdf-kept-original':
        'No safe candidate was smaller than your original file, so the original PDF was kept.',
      'pdf-verify-open-failed':
        'Candidate PDF rejected because it failed to reopen cleanly during verification.',
      'pdf-verify-page-mismatch':
        'Candidate PDF rejected because page count or page dimensions changed.',
      'pdf-verify-blank-page':
        'Candidate PDF rejected because a page rendered blank during verification.',
      'pdf-verify-black-page':
        'Candidate PDF rejected because a page rendered solid black during verification.',
      'pdf-verify-inverted-page':
        'Candidate PDF rejected because colours appeared inverted on a page.',
      'pdf-verify-shifted-page':
        'Candidate PDF rejected because page content shifted unexpectedly.',
      'pdf-verify-text-broken':
        'Candidate PDF rejected because extracted text did not match the original closely enough.',
      'pdf-verify-devanagari-broken':
        'Candidate PDF rejected because Devanagari text characters did not survive accurately.',
      'pdf-verify-low-score':
        'Candidate PDF rejected because visual quality fell below the safety threshold.',
    } satisfies Record<PdfDiagnosticCode, string>,
    errors: {
      'zero-byte': 'This file is empty (0 bytes). Select a saved PDF with actual content.',
      'not-pdf': 'This file does not look like a valid PDF. Choose a .pdf document and try again.',
      'exceeds-input-cap':
        'This PDF exceeds the file size limit for this device (30 MB on mobile, 150 MB on desktop). Split the PDF into smaller parts or try a desktop browser.',
      'password-required':
        'This PDF is protected by an open password. Enter it on your device to unlock and inspect it; it is never stored.',
      'wrong-password':
        'That password did not unlock the PDF. Check spelling and capitalisation, then try again.',
      'restrictions-only':
        'This PDF has permission restrictions only — it is not corrupt. Enter the owner password if you need to remove them.',
      'corrupt-pdf':
        'This PDF could not be read cleanly, even after attempting index recovery. Export a fresh copy from your viewer and try again.',
      'android-cloud-read':
        'Your browser could not read this cloud-backed PDF. Save a local copy on your device and select it again.',
      'out-of-memory':
        'This device ran low on memory while processing the PDF. Split the PDF into fewer pages or try again on a desktop browser.',
      'wasm-load-failed':
        'A required local PDF module failed to load. Check your connection if fetching the optional engine, or refresh and try again.',
      cancelled: 'PDF processing was cancelled.',
      'internal-error':
        'Something went wrong while processing this PDF. Try again or use a different copy.',
    } satisfies Record<PdfErrorCode, string>,
  },
  info: {
    howItWorksHeading: 'How it works',
    howItWorksSteps: [
      'Pick a form rule, paste the requirement text, or choose a target file size.',
      'Drop your JPG, PNG, WebP, or HEIC files. Metadata like GPS location is stripped locally.',
      'The browser searches quality, format, and size options on your device to land cleanly under the limit.',
    ],
    faqHeading: 'Questions',
    faqItems: [
      {
        q: 'Why does the target aim slightly below the written KB limit?',
        a: 'Some portals count 1 KB as 1,000 bytes while others count 1,024 bytes. Targeting a safe window prevents borderline rejections.',
      },
      {
        q: 'Does compressit upload my photos or documents?',
        a: 'No. Every decode, resize, crop, and compression step runs inside your browser using local WebAssembly modules. Nothing leaves your device.',
      },
      {
        q: 'Why will it not binarise thumb impressions or photos?',
        a: 'Pure black-and-white thresholding destroys subtle fingerprint ridge detail and skin tones. That step is restricted to signatures and handwritten declarations.',
      },
      {
        q: 'Can I trust the built-in exam presets forever?',
        a: 'No. Exam boards update upload rules between cycles. Always confirm the limits printed on your own form notification.',
      },
    ],
    privacyHeading: 'Privacy',
    privacyBody:
      'All file processing runs locally in your browser. compressit has no servers receiving your files, no user accounts, no ads, no analytics scripts, and no tracking cookies.',
    termsHeading: 'Terms',
    termsBody:
      'compressit is provided free of charge under the GNU AGPL-3.0 licence, without warranty. You are responsible for checking that your final file matches your destination form rules before submitting.',
    sourceHeading: 'Source code',
    sourceBodyLocal:
      'This build is licensed under GNU AGPL-3.0. Source code distribution is configured with the repository URL at build time.',
    sourceLinkLabel: 'Source code',
    licenseLabel: 'AGPL-3.0',
    footerNavLabel: 'Legal and source links',
    madeBy: 'Made by Amritanshu',
    madeByAria: 'Made by Amritanshu',
    popularLimitsHeading: 'Popular size limits',
  },
  checkFile: {
    heading: 'Check my file',
    overallPass: 'Matches the selected rule',
    overallFail: 'Needs fixes before uploading',
    overallChecked: 'File inspected locally',
    rowFormat: 'Real format',
    rowSize: 'File size',
    rowDimensions: 'Dimensions',
    rowColour: 'Colour profile',
    rowEncoding: 'JPEG encoding',
    rowOrientation: 'Orientation metadata',
    rowTransparency: 'Transparency',
    rowAnimation: 'Animation',
    rowFilename: 'Filename',
    rowPdf: 'PDF protection',
    rowDpi: 'DPI metadata',
    pass: 'Pass',
    fail: 'Issue',
    warn: 'Warning',
    info: 'Note',
    progressive: 'Progressive JPEG',
    baseline: 'Baseline sequential JPEG',
    orientationNormal: 'Normal (1)',
    orientationRotated: 'Rotated ({orientation})',
    transparencyYes: 'Has transparent pixels',
    transparencyNo: 'Opaque',
    animationYes: 'Animated (multiple frames)',
    animationNo: 'Still image',
    pdfLocked: 'Encrypted or password-protected',
    pdfUnlocked: 'Not password-protected',
    pdfMeta: 'PDF {version}',
    pdfPages: '{count} page(s)',
    filenameSafe: 'Safe ASCII name',
    filenameRisky: 'Risky name — suggested: {safeName}',
    fixButton: 'Fix',
    fixHint: 'Apply the active rule and strip risky metadata on your device.',
    colorSpaces: {
      srgb: 'sRGB',
      'display-p3': 'Display P3 (wide gamut)',
      cmyk: 'CMYK (print colour)',
      'icc-other': 'Other embedded ICC profile',
      unknown: 'Unknown',
    } satisfies Record<ColorSpaceKind, string>,
  },
  quality: {
    heading: 'Compression settings',
    presetLegend: 'Quality level',
    smallest: 'Smallest',
    smallestHint: 'Tightest size, softer detail',
    balanced: 'Balanced',
    balancedHint: 'Recommended everyday balance',
    sharpest: 'Sharpest',
    sharpestHint: 'Keeps fine detail, larger file',
    presetOverriddenByRule:
      'With a size limit and "Make it under" checked, compressit picks the sharpest result that fits instead of Smallest / Balanced / Sharpest.',
    makeItUnder: 'Make it under the size limit',
    makeItUnderHint: 'Tries quality, format, and size options automatically.',
    outputFormatLabel: 'Output format',
    formatAuto: 'Auto (match rule or best)',
    formatAutoDesc: 'Follows the active rule, or picks the smallest good format.',
    formatJpeg: 'JPG',
    formatJpegDesc: 'Best for photos and scans; widely accepted by upload portals.',
    formatPng: 'PNG',
    formatPngDesc: 'Lossless for crisp text, screenshots, graphics, and transparency.',
    formatWebp: 'WebP',
    formatWebpDesc: 'Smaller files for web sharing; some strict portals reject it.',
    resizeLegend: 'Resize',
    resizeNone: 'Keep original size',
    resizeNoneDesc: 'Compress quality only without changing width or height.',
    resizePx: 'Exact pixels',
    resizePxDesc: 'Resize to specific width and height in pixels.',
    resizeCm: 'Centimetres and DPI',
    resizeCmDesc: 'Resize using print size in cm and DPI resolution.',
    fitModeLabel: 'Proportion handling',
    fitContain: 'Fit inside (keep proportions)',
    fitContainDesc: 'Shrinks to fit inside the box without cropping or stretching.',
    fitPad: 'Pad with background colour',
    fitPadDesc: 'Fills remaining edges with a solid colour for exact dimensions.',
    fitCrop: 'Crop manually (never silent centre-crop)',
    fitCropDesc: 'Lets you frame the exact area yourself before resizing.',
    fitStretch: 'Stretch to exact box',
    fitStretchDesc: 'Forces exact size, which may distort faces or shapes.',
    stripMetadata: 'Strip metadata (EXIF, GPS, camera tags)',
    grayscale: 'Convert to grayscale',
    safeAsciiFilename: 'Rename output to safe ASCII filename',
  },
  batch: {
    listHeading: 'Files',
    originalNameLabel: 'Original: {name}',
    sizeBeforeAfter: '{before} to {after}',
    savedPercent: '{percent}% smaller',
    grewPercent: '{percent}% larger',
    sameSize: 'Same size',
    qualityLabel: 'Quality: {band}',
    statusQueued: 'Waiting',
    statusChecking: 'Checking file',
    statusProcessing: 'Compressing on your device',
    statusDone: 'Ready',
    statusError: 'Could not process',
    statusCancelled: 'Cancelled',
    stageChecking: 'Checking header',
    stageDecoding: 'Decoding pixels',
    stageClassifying: 'Measuring image type',
    stageCleaning: 'Cleaning scan',
    stageOptimising: 'Finding best fit',
    stageEncoding: 'Encoding output',
    stagePackaging: 'Finishing file',
    chipComPad: 'Padded {bytes} B (COM)',
    chipWhiteFill: 'Filled white background',
    chipFirstFrame: 'First frame kept',
    chipAlreadyFit: 'Metadata stripped only',
    chipOriginalKept: 'Original kept (smaller)',
    chipCloudHint: 'Save locally if from cloud',
    chipCropRequired: 'Needs manual crop',
    chipThumbBlocked: 'Binarisation off (thumb/photo)',
    chipDpiWritten: '{dpi} DPI saved',
    chipDpiWebp: 'No DPI header in WebP',
    chipWasmFallback: 'Wasm privacy fallback',
    compareButton: 'Compare',
    cleanButton: 'Clean signature',
    cropButton: 'Crop photo',
    shareButton: 'Share',
    downloadButton: 'Download',
    reprocessTooltip: 'Re-compress with current settings',
    removeButton: 'Remove',
    cancelButton: 'Cancel',
    downloadAllButton: 'Download all (ZIP)',
    zippingButton: 'Building ZIP',
    clearAllButton: 'Clear all',
    summaryCounts: '{done} of {total} ready',
    summaryWorking: '{count} working',
    summaryErrors: '{count} failed',
    announcedBatchAdded: 'Added {count} file(s) to the queue.',
    announcedDone: 'Finished {name}: {after}.',
    announcedZipReady: 'ZIP download started with {count} file(s).',
    announcedCleared: 'Cleared all files.',
    announcedRemoved: 'Removed {name}.',
    announcedError: 'Could not process {name}.',
  },
  imageRoute: {
    modeTabsLabel: 'Tool mode',
    checkTab: 'Check only',
    compressTab: 'Compress',
    processingHint: 'Processing locally using {count} worker slot(s).',
    checkEmptyHint: 'Add a file above to inspect its real format, size, colour profile, filename, and PDF lock status.',
    dropToStart: 'Add images to start compressing on your device.',
    game: {
      title: 'Hit the limit',
      score: '{streak} · best {best}',
      idleHint: 'While you wait: hit the green band',
      playingHint: 'Tap Stop inside the green band',
      hit: 'Fits',
      over: 'Over',
      short: 'Short',
      playButton: 'Play',
      stopButton: 'Stop',
      nextButton: 'Next',
      retryButton: 'Again',
    },
  },
  langSwitcher: {
    label: 'Language',
    en: 'EN',
    hi: 'हिन्दी',
    switchToHi: 'Switch language to Hindi (हिन्दी)',
    switchToEn: 'Switch language to English',
  },
  pwa: {
    updateTitle: 'A newer version is ready',
    updateBody: 'Reload to get the latest fixes. Your current files stay on your device.',
    updateAction: 'Reload now',
    updateLater: 'Later',
    updateDeferredWhileBusy: 'An update is ready and will appear once your current task finishes.',
    installTitle: 'Install compressit',
    installBody: 'Add it to your home screen for quick offline access with no ads or tracking.',
    installAction: 'Install',
    installDismiss: 'Not now',
  },
  inAppBrowser: {
    title: 'Open in Chrome or Safari',
    body: 'This in-app browser can block downloads, camera access, or saving files. Open this page in your main browser for the most reliable result.',
    copyLink: 'Copy link',
    copied: 'Link copied',
    dismiss: 'Dismiss',
  },
  leaveWarning: {
    message: 'A file is still being processed on your device. Leaving this page will cancel it.',
  },
  shareTarget: {
    hint: 'Tip: On Android, you can share photos or PDFs straight to compressit from your gallery or Files app after installing.',
    receivedImages: 'Loaded {count} shared image(s) on your device.',
    receivedPdf: 'Loaded shared PDF on your device.',
    emptyOrWrongType: 'No supported image or PDF file was found in that share.',
  },
  notFound: {
    title: 'Page not found — compressit',
    heading: 'Page not found',
    body: 'That page does not exist. Head back to compress your files.',
    backButton: 'Back to compressor',
  },
  infoImage: {
    howItWorksHeading: 'How image compression works',
    howItWorksSteps: [
      'Pick a form rule, paste the requirement text, or choose a target file size.',
      'Drop your JPG, PNG, WebP, or HEIC files. Metadata like GPS location is stripped locally.',
      'compressit tests quality, format, and size options on your device to land safely under the limit.',
    ],
    faqHeading: 'Image questions',
    faqItems: [
      {
        q: 'Why does the target aim slightly below the written KB limit?',
        a: 'Some portals count 1 KB as 1,000 bytes while others count 1,024 bytes. Targeting a safe window prevents borderline rejections.',
      },
      {
        q: 'Does compressit upload my photos or signatures?',
        a: 'No. Every decode, resize, crop, and compression step runs inside your browser using local WebAssembly modules. Nothing leaves your device.',
      },
      {
        q: 'Why will it not binarise thumb impressions or photos?',
        a: 'Pure black-and-white thresholding destroys subtle fingerprint ridge detail and skin tones. That step is restricted to signatures and handwritten declarations.',
      },
      {
        q: 'Can I trust the built-in exam presets forever?',
        a: 'No. Exam boards update upload rules between cycles. Always confirm the limits printed on your own form notification.',
      },
    ],
  },
  infoPdf: {
    howItWorksHeading: 'How PDF compression works',
    howItWorksSteps: [
      'Pick a target size (or leave no fixed limit) and drop one PDF file.',
      'compressit inspects pages, images, fonts, forms, signatures, and attachments on your device.',
      'Safe engines run locally and verify every page before letting you download. Signed PDFs, forms, and attachments are never altered silently.',
    ],
    faqHeading: 'PDF questions',
    faqItems: [
      {
        q: 'What happens to password-protected or signed PDFs?',
        a: 'Passwords are used only on your device and never stored; the compressed output is unlocked. Signed PDFs are blocked until you confirm because any edit breaks cryptographic signatures.',
      },
      {
        q: 'Why is the optional full PDF engine (~15 MB) only downloaded when needed?',
        a: 'Most PDFs shrink using the fast built-in engines with zero extra download. Ghostscript is fetched once only if you allow it and the smaller engines cannot reach your limit.',
      },
      {
        q: 'Why can some PDFs not shrink below a certain size?',
        a: 'Embedded fonts, vector text, attachments, or protected images create a non-shrinkable floor. You can check the size breakdown or use smallest rasterised mode if selectable text is not required.',
      },
      {
        q: 'Are my PDFs uploaded to a server?',
        a: 'No. Inspection, unlocking, compression, and page-by-page verification all happen locally inside your browser.',
      },
    ],
  },
  seo: {
    compressImage20kb: {
      title: 'Compress image to 20 KB online, on your device — compressit',
      description:
        'Shrink JPG, PNG, WebP, or HEIC images under 20 KB locally in your browser. Useful for signatures and small portal uploads, with no file uploads.',
      headline: 'Compress image under 20 KB',
      subhead: 'Target pre-set to 20 KB. Processed on your device — nothing is uploaded.',
      intro:
        'Many application forms ask for signatures or small scans under 20 KB. compressit aims inside a safe byte window below 20 KB so portals counting 1,000 bytes or 1,024 bytes per KB both accept the file.',
      tips: [
        'Use the Clean signature tool on uneven paper scans before compressing.',
        'JPG usually gives the smallest result for ink signatures and small scans.',
        'Check your form notification for exact pixel dimensions, because pixel size matters as much as KB.',
      ],
    },
    compressImage50kb: {
      title: 'Compress image to 50 KB online, on your device — compressit',
      description:
        'Compress passport photos, thumb impressions, or scans under 50 KB inside your browser. Zero uploads, GPS metadata stripped locally.',
      headline: 'Compress image under 50 KB',
      subhead: 'Target pre-set to 50 KB. Processed on your device — nothing is uploaded.',
      intro:
        'A 50 KB ceiling is common for passport-style photographs and thumb impressions on exam and ID portals. Your image stays on your device while compressit strips camera metadata and tunes quality to fit cleanly.',
      tips: [
        'Photos and thumb impressions never use black-and-white binarisation, keeping facial tones and ridge detail intact.',
        'If your form specifies width and height (for example 200×230 px), set them in the rule panel so cropping stays manual and accurate.',
        'Always compare before and after at 2× zoom to verify text and edges stay readable.',
      ],
    },
    compressImage100kb: {
      title: 'Compress image to 100 KB online, on your device — compressit',
      description:
        'Reduce JPG, PNG, WebP, or HEIC images under 100 KB without uploading them. Built for handwritten declarations, photos, and document scans.',
      headline: 'Compress image under 100 KB',
      subhead: 'Target pre-set to 100 KB. Processed on your device — nothing is uploaded.',
      intro:
        'Under 100 KB leaves plenty of room for handwritten declarations, clear portrait photos, and single-page document photos while still meeting strict portal upload limits.',
      tips: [
        'Keep JPG output for photographs and colour scans; try PNG only for crisp flat graphics.',
        'Rotate or crop to the exact required frame before saving so nothing important is cut off.',
        'GPS location and EXIF camera tags are stripped automatically during compression.',
      ],
    },
    compressImage200kb: {
      title: 'Compress image to 200 KB online, on your device — compressit',
      description:
        'Reduce JPG, PNG, WebP, or HEIC images under 200 KB locally in your browser. Ideal for clear document scans, ID photos, and online forms with no uploads.',
      headline: 'Compress image under 200 KB',
      subhead: 'Target pre-set to 200 KB. Processed on your device — nothing is uploaded.',
      intro:
        'Under 200 KB preserves sharp text and photo detail for single-page document scans, marksheet photos, and KYC uploads while fitting standard portal ceilings on both 1,000-byte and 1,024-byte KB calculators.',
      tips: [
        'Use JPG for camera photos and coloured scans; keep PNG only for flat graphics or screenshots.',
        'For photographed documents, crop out excess table background before compressing to preserve readable text.',
        'GPS location and camera metadata are removed locally without uploading your file.',
      ],
    },
    compressImage1mb: {
      title: 'Compress image to 1 MB online, on your device — compressit',
      description:
        'Shrink large phone photos and scans under 1 MB inside your browser. Zero uploads, private metadata stripped automatically, high visual detail preserved.',
      headline: 'Compress image under 1 MB',
      subhead: 'Target pre-set to 1 MB. Processed on your device — nothing is uploaded.',
      intro:
        'A 1 MB cap works well for email attachments, profile uploads, and high-detail document images. compressit tunes resolution and quality together so 12 MP phone photos stay crisp below 1,000,000 bytes.',
      tips: [
        'Auto format keeps compatible photos as JPG and switches only when the active rule requires it.',
        'Batch up to 30 images on desktop or 15 on mobile and download them together as a ZIP.',
        'Use the Compare view at 2× zoom if you want to verify fine details before sending.',
      ],
    },
    compressPdf100kb: {
      title: 'Compress PDF to 100 KB online, on your device — compressit',
      description:
        'Reduce PDF files under 100 KB locally in your browser. Inspects images, fonts, forms, and signatures before compressing. Nothing is uploaded.',
      headline: 'Compress PDF under 100 KB',
      subhead: 'Target pre-set to 100 KB. Analysed and compressed on your device.',
      intro:
        'A 100 KB PDF limit is tight, especially for multi-page scans or documents with embedded fonts. compressit measures where the bytes live first, replaces only safe image streams, and tells you upfront if fixed fonts or attachments set a higher floor.',
      tips: [
        'If your scan cannot reach 100 KB losslessly, check the breakdown card to see whether images or fonts dominate.',
        'Selectable text, links, and fillable forms survive default image-only compression.',
        'Signed PDFs are blocked from modification until you explicitly confirm breaking the signature.',
      ],
    },
    compressPdf200kb: {
      title: 'Compress PDF to 200 KB online, on your device — compressit',
      description:
        'Shrink PDF documents under 200 KB locally in your browser. Checks fonts, images, forms, and signatures before compressing. Nothing is uploaded.',
      headline: 'Compress PDF under 200 KB',
      subhead: 'Target pre-set to 200 KB. Analysed and compressed on your device.',
      intro:
        'Reaching 200 KB depends on what is inside the PDF. compressit inspects image weight, fonts, forms, and attachments first, then runs safe local engines and checks every page before offering a download.',
      tips: [
        'Digital PDFs with heavy embedded fonts or attachments may have a floor above 200 KB; check the breakdown card.',
        'Signed PDFs and fillable forms are protected unless you explicitly allow changes.',
        'If normal compression stays above 200 KB and selectable text is not required, you can opt into smallest rasterised mode.',
      ],
    },
    compressPdf500kb: {
      title: 'Compress PDF to 500 KB online, on your device — compressit',
      description:
        'Compress resumes, marksheets, and multi-page PDFs under 500 KB in your browser. Private local processing with page and Devanagari text checks.',
      headline: 'Compress PDF under 500 KB',
      subhead: 'Target pre-set to 500 KB. Analysed and compressed on your device.',
      intro:
        'Under 500 KB is the sweet spot for resumes, certificates, and multi-page scanned applications. compressit allocates the byte budget across images to lift the weakest page first while keeping selectable text intact.',
      tips: [
        'Compare pages side by side after compression to check small stamps, signatures, and Hindi/Devanagari text.',
        'If a password-protected PDF needs unlocking, the password stays strictly in memory on your device.',
        'Ghostscript (~15 MB) downloads once from the same origin only when fonts or vectors need deeper reduction.',
      ],
    },
  },
} as const;

type Widen<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer U)[]
        ? readonly Widen<U>[]
        : T extends Record<string, unknown>
          ? { readonly [K in keyof T]: Widen<T[K]> }
          : T;

export type TranslationDict = Widen<typeof en>;

export function formatDiagnostic(
  code: DiagnosticCode,
  params?: Record<string, string | number | boolean>,
  dict: TranslationDict = en,
): string {
  return formatTemplate(dict.diagnostics[code], params);
}

export function formatError(
  code: ErrorCode,
  detail?: string,
  dict: TranslationDict = en,
): string {
  const base = dict.errors[code];
  return detail ? `${base} (${detail})` : base;
}

export function formatQualityBand(band: QualityBand, dict: TranslationDict = en): string {
  return dict.qualityBand[band];
}

export function getPresetLabel(labelKey: string, dict: TranslationDict = en): string {
  return dict.presets.labels[labelKey] ?? labelKey;
}

export function getPresetGroupLabel(labelKey: string, dict: TranslationDict = en): string {
  return dict.presets.groups[labelKey] ?? labelKey;
}

export function formatPdfDiagnostic(
  code: PdfDiagnosticCode,
  params?: Record<string, string | number | boolean>,
  dict: TranslationDict = en,
): string {
  return formatTemplate(dict.pdf.diagnostics[code], params);
}

export function formatPdfError(
  code: PdfErrorCode,
  params?: Record<string, string | number | boolean>,
  dict: TranslationDict = en,
): string {
  const base = formatTemplate(dict.pdf.errors[code], params);
  const detail = params?.detail;
  if (typeof detail === 'string' && detail.trim().length > 0 && !base.includes(detail)) {
    return `${base} (${detail})`;
  }
  return base;
}

export function formatPdfEngineLabel(
  id: PdfEngineId | 'original',
  dict: TranslationDict = en,
): string {
  return dict.pdf.engines[id];
}
