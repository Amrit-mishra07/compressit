import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import type { DocKind, FormRule, PresetRule, SignatureCleanupOptions } from '../types';
import { BatchActions } from '../components/BatchActions';
import { BatchItemCard } from '../components/BatchItemCard';
import { CheckFilePanel } from '../components/CheckFilePanel';
import { CompareViewer } from '../components/CompareViewer';
import { Dropzone } from '../components/Dropzone';
import { LimitGame } from '../components/LimitGame';
import { LimitGauge } from '../components/LimitGauge';
import { MascotArt } from '../components/MascotArt';
import { PhotoCropModal } from '../components/PhotoCropModal';
import { QualityControls } from '../components/QualityControls';
import type { QualityControlsState } from '../components/QualityControls';
import { RulePanel } from '../components/RulePanel';
import { SignatureCleanupModal } from '../components/SignatureCleanupModal';
import { kbToMaxBytes } from '../core/bytes';
import type { SeoRouteId } from '../data/seoRoutes';
import { useActiveWorkGuards } from '../hooks/useActiveWorkGuards';
import { useBatchProcessor } from '../hooks/useBatchProcessor';
import { useWorkStatus } from '../hooks/useWorkStatus';
import { useI18n } from '../i18n';
import { consumeSharedFiles, isShareTargetLikelySupported } from '../utils/shareTarget';
import { parseImageQueryRule } from '../utils/urlRuleParams';

type WorkspaceMode = 'compress' | 'check';

const DEFAULT_QUALITY: QualityControlsState = {
  qualityPreset: 'balanced',
  makeItUnder: true,
  outputFormat: 'auto',
  resize: { mode: 'none', fit: 'contain' },
  stripMetadata: true,
  grayscale: false,
  safeAsciiFilename: true,
};

const DEFAULT_CLEANUP: SignatureCleanupOptions = {
  enabled: true,
  flattenLighting: true,
  deskew: true,
  cropToInk: true,
  marginPx: 8,
};

function createInitialRule(initialMaxKb?: number): FormRule | undefined {
  if (!initialMaxKb || !Number.isFinite(initialMaxKb) || initialMaxKb <= 0) {
    return undefined;
  }
  return {
    maxBytes: kbToMaxBytes(initialMaxKb),
    formats: [],
  };
}

export interface ImageRouteProps {
  initialMaxKb?: number;
  seoRouteId?: SeoRouteId;
}

export function ImageRoute({ initialMaxKb, seoRouteId }: ImageRouteProps) {
  const { dict, formatDiagnostic, formatTemplate, getPresetLabel } = useI18n();
  const { setWorkActive, markCompressionSuccess } = useWorkStatus();
  const location = useLocation();
  const navigate = useNavigate();
  const processor = useBatchProcessor();

  const seoEntry = seoRouteId ? dict.seo[seoRouteId] : undefined;

  const [mode, setMode] = useState<WorkspaceMode>('compress');
  const [initialQueryRule] = useState(() => parseImageQueryRule(location.search));
  const [activeRule, setActiveRule] = useState<FormRule | undefined>(() =>
    initialQueryRule ? initialQueryRule.rule : createInitialRule(initialMaxKb),
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(
    () => initialQueryRule?.preset?.id ?? null,
  );
  const [sourceRuleName, setSourceRuleName] = useState<string | undefined>(() =>
    initialQueryRule
      ? initialQueryRule.preset
        ? getPresetLabel(initialQueryRule.preset.labelKey)
        : initialQueryRule.label
      : initialMaxKb
        ? `≤ ${initialMaxKb} KB`
        : undefined,
  );
  const [docKind, setDocKind] = useState<DocKind | undefined>(
    () => initialQueryRule?.preset?.docKind,
  );
  const [allowBinarize, setAllowBinarize] = useState(() =>
    initialQueryRule?.preset
      ? initialQueryRule.preset.allowBinarize &&
        initialQueryRule.preset.docKind !== 'thumb' &&
        initialQueryRule.preset.docKind !== 'photo'
      : !initialMaxKb,
  );
  const [quality, setQuality] = useState<QualityControlsState>(() => {
    const qRule = initialQueryRule?.rule;
    if (!qRule) return DEFAULT_QUALITY;
    return {
      ...DEFAULT_QUALITY,
      makeItUnder: true,
      resize:
        qRule.widthPx && qRule.heightPx
          ? {
              mode: 'px',
              widthPx: qRule.widthPx,
              heightPx: qRule.heightPx,
              fit: 'contain',
            }
          : DEFAULT_QUALITY.resize,
      grayscale: Boolean(qRule.grayscale),
    };
  });
  const [shareHintVisible, setShareHintVisible] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);

  const [compareId, setCompareId] = useState<string | null>(null);
  const [cropId, setCropId] = useState<string | null>(null);
  const [cleanupId, setCleanupId] = useState<string | null>(null);
  const [cleanupOpts, setCleanupOpts] = useState<SignatureCleanupOptions>(DEFAULT_CLEANUP);
  const [cleanupPreviewUrl, setCleanupPreviewUrl] = useState<string | undefined>(undefined);
  const [cleanupInkRatio, setCleanupInkRatio] = useState<number | undefined>(undefined);
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const cleanupUrlRef = useRef<string | undefined>(undefined);
  const cleanupReqSeqRef = useRef(0);
  const cleanupOpenIdRef = useRef<string | null>(null);
  const sharedConsumedRef = useRef(false);

  const totalCount = processor.items.length;
  const doneItems = processor.items.filter((i) => i.status === 'done' && i.result);
  const processingCount = processor.items.filter(
    (i) => i.status === 'queued' || i.status === 'checking' || i.status === 'processing',
  ).length;
  const errorCount = processor.items.filter((i) => i.status === 'error').length;
  const isWorking = processingCount > 0 || processor.isZipping;

  useActiveWorkGuards(isWorking);

  useEffect(() => {
    setWorkActive('image', isWorking);
    return () => {
      setWorkActive('image', false);
    };
  }, [isWorking, setWorkActive]);

  useEffect(() => {
    if (doneItems.length > 0) {
      markCompressionSuccess();
    }
  }, [doneItems.length, markCompressionSuccess]);

  useEffect(() => {
    document.title = seoEntry ? seoEntry.title : dict.hero.pageTitleImage;
    const description = seoEntry ? seoEntry.description : dict.hero.subhead;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'description');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', description);
  }, [seoEntry, dict.hero.pageTitleImage, dict.hero.subhead]);

  useEffect(() => {
    setShareHintVisible(isShareTargetLikelySupported());
  }, []);

  useEffect(() => {
    return () => {
      cleanupReqSeqRef.current += 1;
      cleanupOpenIdRef.current = null;
      if (cleanupUrlRef.current) {
        URL.revokeObjectURL(cleanupUrlRef.current);
        cleanupUrlRef.current = undefined;
      }
    };
  }, []);

  const currentConfig = useCallback(
    () => ({
      mode,
      rule: activeRule,
      sourceRuleName,
      docKind,
      allowBinarize,
      quality,
    }),
    [mode, activeRule, sourceRuleName, docKind, allowBinarize, quality],
  );

  const configSig = JSON.stringify({
    rule: activeRule ?? null,
    docKind: docKind ?? null,
    allowBinarize,
    quality,
  });
  const [lastAppliedSig, setLastAppliedSig] = useState(configSig);
  const itemsRef = useRef(processor.items);
  itemsRef.current = processor.items;

  const settingsStale = mode === 'compress' && totalCount > 0 && configSig !== lastAppliedSig;

  const handleFiles = useCallback(
    (files: File[]) => {
      setLastAppliedSig(configSig);
      void processor.addFiles(files, currentConfig());
    },
    [processor, currentConfig, configSig],
  );

  const handleReprocessItem = useCallback(
    (id: string) => {
      setLastAppliedSig(configSig);
      void processor.reprocessItem(id, currentConfig());
    },
    [processor, currentConfig, configSig],
  );

  // Auto-reprocess existing image items (debounced) when compression settings change.
  useEffect(() => {
    if (mode !== 'compress') return;
    if (totalCount === 0) {
      if (configSig !== lastAppliedSig) {
        setLastAppliedSig(configSig);
      }
      return;
    }
    if (configSig === lastAppliedSig) return;

    const timer = window.setTimeout(() => {
      const cfg = currentConfig();
      setLastAppliedSig(configSig);
      for (const item of itemsRef.current) {
        if (item.report?.detectedFormat === 'pdf' || item.status === 'checking') {
          continue;
        }
        void processor.reprocessItem(item.id, cfg);
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [mode, totalCount, configSig, lastAppliedSig, currentConfig, processor]);

  // Consume Web Share Target files exactly once (guarded against React StrictMode double-invoke).
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('shared') !== '1' || sharedConsumedRef.current) {
      return;
    }
    sharedConsumedRef.current = true;
    params.delete('shared');
    const search = params.toString();
    navigate(`${location.pathname}${search ? `?${search}` : ''}${location.hash}`, {
      replace: true,
    });

    void consumeSharedFiles('image').then((files) => {
      if (files.length > 0) {
        setLastAppliedSig(configSig);
        setShareNotice(formatTemplate(dict.shareTarget.receivedImages, { count: files.length }));
        void processor.addFiles(files, currentConfig());
      } else {
        setShareNotice(dict.shareTarget.emptyOrWrongType);
      }
    });
  }, [
    location.search,
    location.pathname,
    location.hash,
    navigate,
    processor,
    currentConfig,
    configSig,
    formatTemplate,
    dict.shareTarget.receivedImages,
    dict.shareTarget.emptyOrWrongType,
  ]);

  const handleSelectPreset = (preset: PresetRule) => {
    setSelectedPresetId(preset.id);
    setSourceRuleName(getPresetLabel(preset.labelKey));
    setActiveRule({
      minBytes: preset.minBytes,
      maxBytes: preset.maxBytes,
      widthPx: preset.widthPx,
      heightPx: preset.heightPx,
      formats: preset.formats,
      dpi: preset.dpi,
      grayscale: preset.grayscale,
      background: preset.background,
      filenamePattern: preset.filenamePattern,
      sourceUrl: preset.sourceUrl,
      verifiedOn: preset.verifiedOn,
    });
    setDocKind(preset.docKind);
    setAllowBinarize(preset.allowBinarize && preset.docKind !== 'thumb' && preset.docKind !== 'photo');
    setQuality((prev) => ({
      ...prev,
      makeItUnder: true,
      outputFormat: 'auto',
      resize:
        preset.widthPx && preset.heightPx
          ? {
              mode: 'px',
              widthPx: preset.widthPx,
              heightPx: preset.heightPx,
              fit: 'contain',
            }
          : { mode: 'none', fit: 'contain' },
      grayscale: Boolean(preset.grayscale),
    }));
  };

  const handleApplyCustomRule = (
    rule: FormRule,
    label: string,
    nextDocKind?: DocKind,
    nextAllowBinarize?: boolean,
  ) => {
    setSelectedPresetId(null);
    setSourceRuleName(label);
    setActiveRule(rule);
    setDocKind(nextDocKind);
    setAllowBinarize(
      Boolean(nextAllowBinarize) && nextDocKind !== 'thumb' && nextDocKind !== 'photo',
    );
    setQuality((prev) => ({
      ...prev,
      makeItUnder: true,
      resize:
        rule.widthPx && rule.heightPx
          ? {
              mode: 'px',
              widthPx: rule.widthPx,
              heightPx: rule.heightPx,
              fit: prev.resize.fit,
            }
          : prev.resize,
    }));
  };

  const handleClearRule = () => {
    setSelectedPresetId(null);
    setSourceRuleName(undefined);
    setActiveRule(undefined);
    setDocKind(undefined);
    setAllowBinarize(true);
    setQuality((prev) => ({
      ...prev,
      resize: { mode: 'none', fit: 'contain' },
    }));
  };

  const loadCleanupPreview = useCallback(
    async (id: string, opts: SignatureCleanupOptions) => {
      const reqId = ++cleanupReqSeqRef.current;
      setCleanupLoading(true);
      try {
        const res = await processor.requestCleanupPreview(id, opts, {
          docKind,
          allowBinarize,
        });
        // Discard stale or late responses if options changed or modal closed/switched.
        if (reqId !== cleanupReqSeqRef.current || cleanupOpenIdRef.current !== id) {
          if (res?.url) URL.revokeObjectURL(res.url);
          return;
        }
        if (cleanupUrlRef.current) {
          URL.revokeObjectURL(cleanupUrlRef.current);
          cleanupUrlRef.current = undefined;
        }
        if (res?.url) {
          cleanupUrlRef.current = res.url;
          setCleanupPreviewUrl(res.url);
          setCleanupInkRatio(res.inkRatio);
        } else {
          setCleanupPreviewUrl(undefined);
          setCleanupInkRatio(undefined);
        }
      } finally {
        if (reqId === cleanupReqSeqRef.current) {
          setCleanupLoading(false);
        }
      }
    },
    [processor, docKind, allowBinarize],
  );

  const openCleanupModal = (id: string) => {
    const details = processor.getItemDetails(id);
    if (!details) return;
    const effectiveDocKind: DocKind | undefined =
      docKind === 'thumb' || docKind === 'photo'
        ? docKind
        : (details.docKind ?? docKind);
    const effectiveAllowBinarize =
      allowBinarize &&
      details.allowBinarize &&
      effectiveDocKind !== 'thumb' &&
      effectiveDocKind !== 'photo';

    const opts = details.cleanup ?? DEFAULT_CLEANUP;
    cleanupReqSeqRef.current += 1;
    cleanupOpenIdRef.current = id;
    setCleanupOpts(opts);
    setCleanupId(id);
    setCleanupPreviewUrl(undefined);
    setCleanupInkRatio(undefined);
    if (effectiveAllowBinarize) {
      void loadCleanupPreview(id, opts);
    }
  };

  const closeCleanupModal = () => {
    cleanupReqSeqRef.current += 1;
    cleanupOpenIdRef.current = null;
    setCleanupId(null);
    setCleanupLoading(false);
    if (cleanupUrlRef.current) {
      URL.revokeObjectURL(cleanupUrlRef.current);
      cleanupUrlRef.current = undefined;
    }
    setCleanupPreviewUrl(undefined);
    setCleanupInkRatio(undefined);
  };

  const compareItem = compareId ? processor.getItemDetails(compareId) : null;
  const cropItem = cropId ? processor.getItemDetails(cropId) : null;
  const cleanupItem = cleanupId ? processor.getItemDetails(cleanupId) : null;

  return (
    <main className="page-stack">
      <div className="hero-block">
        <h1 id="content" tabIndex={-1}>
          {seoEntry ? seoEntry.headline : dict.hero.headline}
        </h1>
        <p className="hero-subhead">{seoEntry ? seoEntry.subhead : dict.hero.subhead}</p>
      </div>

      {shareNotice && (
        <div className="notice notice--info" role="status">
          <Info className="notice-icon" aria-hidden="true" />
          <p>{shareNotice}</p>
        </div>
      )}

      {processor.canvasNoiseDetected && (
        <div className="notice notice--info" role="status">
          <Info className="notice-icon" aria-hidden="true" />
          <p>{formatDiagnostic('canvas-noise-detected')}</p>
        </div>
      )}

      {processor.batchNotice && (
        <div className="notice notice--warn" role="alert">
          <AlertTriangle className="notice-icon" aria-hidden="true" />
          <p>{processor.batchNotice}</p>
        </div>
      )}

      <div className="workspace-grid">
        <div className="workspace-primary page-stack">
          <div className="mode-tabs" role="group" aria-label={dict.imageRoute.modeTabsLabel}>
            <button
              type="button"
              className="mode-tab"
              aria-pressed={mode === 'compress'}
              onClick={() => setMode('compress')}
            >
              {dict.imageRoute.compressTab}
            </button>
            <button
              type="button"
              className="mode-tab"
              aria-pressed={mode === 'check'}
              onClick={() => setMode('check')}
            >
              {dict.imageRoute.checkTab}
            </button>
          </div>

          <Dropzone
            onFiles={handleFiles}
            maxBatchCount={processor.maxBatchCount}
            isMobile={processor.isMobile}
          />

          {shareHintVisible && totalCount === 0 && (
            <p className="muted-text">{dict.shareTarget.hint}</p>
          )}

          {activeRule && totalCount === 0 && (
            <LimitGauge
              maxBytes={activeRule.maxBytes}
              minBytes={activeRule.minBytes}
              label={sourceRuleName}
            />
          )}

          {totalCount > 0 ? (
            <section className="page-stack" aria-labelledby="files-heading">
              <div className="panel-header">
                <h2 id="files-heading">{dict.batch.listHeading}</h2>
                <span className="muted-text tabular-nums">
                  {formatTemplate(dict.imageRoute.processingHint, {
                    count: processor.concurrency,
                  })}
                </span>
              </div>

              {mode === 'check' ? (
                <div className="page-stack">
                  {processor.items.map((item) =>
                    item.report ? (
                      <CheckFilePanel
                        key={item.id}
                        filename={item.originalFilename}
                        report={item.report}
                        rule={activeRule}
                        fixDisabled={processingCount > 0}
                        onFix={() => {
                          setMode('compress');
                          setLastAppliedSig(configSig);
                          void processor.reprocessItem(item.id, {
                            ...currentConfig(),
                            mode: 'compress',
                          });
                        }}
                      />
                    ) : (
                      <BatchItemCard
                        key={item.id}
                        item={item}
                        rule={activeRule}
                        onRemove={processor.removeItem}
                      />
                    ),
                  )}
                </div>
              ) : (
                <ul className="batch-list">
                  {processor.items.map((item) =>
                    item.report?.detectedFormat === 'pdf' ? (
                      <li key={item.id}>
                        <CheckFilePanel
                          filename={item.originalFilename}
                          report={item.report}
                          rule={activeRule}
                        />
                      </li>
                    ) : (
                      <BatchItemCard
                        key={item.id}
                        item={item}
                        rule={activeRule}
                        activeDocKind={docKind}
                        activeAllowBinarize={allowBinarize}
                        onCompare={setCompareId}
                        onCrop={setCropId}
                        onClean={openCleanupModal}
                        onShare={(id) => void processor.shareItem(id)}
                        onDownload={processor.downloadItem}
                        onReprocess={handleReprocessItem}
                        settingsStale={settingsStale}
                        onCancel={processor.cancelItem}
                        onRemove={processor.removeItem}
                      />
                    ),
                  )}
                </ul>
              )}

              {mode === 'compress' &&
                doneItems.length > 0 &&
                processingCount === 0 &&
                errorCount === 0 && (
                  <div className="mascot-state-row">
                    <MascotArt variant="success" size="sm" />
                    <p className="muted-text tabular-nums">
                      {formatTemplate(dict.batch.summaryCounts, {
                        done: doneItems.length,
                        total: totalCount,
                      })}
                    </p>
                  </div>
                )}

              {mode === 'compress' && (
                <BatchActions
                  totalCount={totalCount}
                  doneCount={doneItems.length}
                  processingCount={processingCount}
                  errorCount={errorCount}
                  isZipping={processor.isZipping}
                  onDownloadAll={processor.downloadAllZip}
                  onClearAll={processor.clearAll}
                  statusMessage={processor.liveStatus}
                />
              )}
            </section>
          ) : (
            <div className="mascot-empty-row">
              <div className="mascot-empty-art">
                <MascotArt variant="empty-state" lazy />
              </div>
              <div className="mascot-empty-body">
                <p className="muted-text mascot-empty-text">
                  {mode === 'check' ? dict.imageRoute.checkEmptyHint : dict.imageRoute.dropToStart}
                </p>
                <LimitGame />
              </div>
            </div>
          )}
        </div>

        <div className="workspace-sidebar page-stack">
          <RulePanel
            activeRule={activeRule}
            selectedPresetId={selectedPresetId}
            sourceRuleName={sourceRuleName}
            onSelectPreset={handleSelectPreset}
            onApplyCustomRule={handleApplyCustomRule}
            onClearRule={handleClearRule}
          />

          {mode === 'compress' && (
            <QualityControls
              value={quality}
              onChange={setQuality}
              hasRule={Boolean(activeRule)}
              ruleLockedFormat={Boolean(activeRule && activeRule.formats.length === 1)}
              ruleLockedDimensions={Boolean(activeRule?.widthPx && activeRule?.heightPx)}
            />
          )}
        </div>
      </div>

      {seoEntry && (
        <section className="seo-intro" aria-label={seoEntry.headline}>
          <p className="seo-intro-lead">{seoEntry.intro}</p>
          <ul className="seo-tips">
            {seoEntry.tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </section>
      )}

      {compareId && compareItem?.previewUrl && compareItem.outputUrl && compareItem.result && (
        <CompareViewer
          mode="modal"
          open
          beforeUrl={compareItem.previewUrl}
          afterUrl={compareItem.outputUrl}
          beforeBytes={compareItem.result.originalBytes}
          afterBytes={compareItem.result.outputBytes}
          width={compareItem.result.width}
          height={compareItem.result.height}
          qualityBand={compareItem.result.qualityBand}
          qualityScoreAvailable={compareItem.result.qualityScoreAvailable}
          onClose={() => setCompareId(null)}
        />
      )}

      {cropId &&
        cropItem?.previewUrl &&
        cropItem.report?.width !== undefined &&
        cropItem.report?.height !== undefined && (
          <PhotoCropModal
            open
            imageUrl={cropItem.previewUrl}
            sourceWidth={cropItem.report.width}
            sourceHeight={cropItem.report.height}
            targetWidthPx={activeRule?.widthPx}
            targetHeightPx={activeRule?.heightPx}
            initialCrop={cropItem.crop}
            showHeadGuideDefault={docKind === 'photo'}
            onCancel={() => setCropId(null)}
            onApply={(crop) => {
              const targetId = cropId;
              setCropId(null);
              void processor.reprocessItem(targetId, { ...currentConfig(), mode: 'compress' }, { crop });
            }}
          />
        )}

      {cleanupId &&
        cleanupItem?.previewUrl &&
        (() => {
          const effectiveDocKind: DocKind | undefined =
            docKind === 'thumb' || docKind === 'photo'
              ? docKind
              : (cleanupItem.docKind ?? docKind);
          const effectiveAllowBinarize =
            allowBinarize &&
            cleanupItem.allowBinarize &&
            effectiveDocKind !== 'thumb' &&
            effectiveDocKind !== 'photo';
          return (
            <SignatureCleanupModal
              open
              beforeUrl={cleanupItem.previewUrl}
              previewUrl={effectiveAllowBinarize ? cleanupPreviewUrl : undefined}
              isPreviewLoading={effectiveAllowBinarize && cleanupLoading}
              inkRatio={effectiveAllowBinarize ? cleanupInkRatio : undefined}
              docKind={effectiveDocKind}
              allowBinarize={effectiveAllowBinarize}
              options={cleanupOpts}
              onOptionsChange={(next) => {
                setCleanupOpts(next);
                if (effectiveAllowBinarize) {
                  void loadCleanupPreview(cleanupId, next);
                }
              }}
              onCancel={closeCleanupModal}
              onApply={(next) => {
                if (!effectiveAllowBinarize) {
                  closeCleanupModal();
                  return;
                }
                const targetId = cleanupId;
                closeCleanupModal();
                void processor.reprocessItem(
                  targetId,
                  { ...currentConfig(), mode: 'compress' },
                  { cleanup: next },
                );
              }}
            />
          );
        })()}
    </main>
  );
}
