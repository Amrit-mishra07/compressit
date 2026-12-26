import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import { PdfAnalysisPanel } from '../components/pdf/PdfAnalysisPanel';
import { PdfDropzone } from '../components/pdf/PdfDropzone';
import { PdfGuardsPanel, type PdfGuardsState } from '../components/pdf/PdfGuardsPanel';
import { PdfProgressPanel } from '../components/pdf/PdfProgressPanel';
import { PdfResultPanel } from '../components/pdf/PdfResultPanel';
import { PdfTargetPicker } from '../components/pdf/PdfTargetPicker';
import { kbToMaxBytes } from '../core/bytes';
import type { SeoRouteId } from '../data/seoRoutes';
import { useActiveWorkGuards } from '../hooks/useActiveWorkGuards';
import { usePdfProcessor } from '../hooks/usePdfProcessor';
import { useWorkStatus } from '../hooks/useWorkStatus';
import { useI18n } from '../i18n';
import { MascotArt } from '../components/MascotArt';
import { PDF_TARGET_PRESETS } from '../pdf/constants';
import type { PdfAnalysis, PdfTargetSpec } from '../types/pdf';
import { canShareFile, shareFile, triggerDownload } from '../utils/download';
import { consumeSharedFiles, isShareTargetLikelySupported } from '../utils/shareTarget';
import { parsePdfQueryTarget } from '../utils/urlRuleParams';

const DEFAULT_PRESET = PDF_TARGET_PRESETS[2] ?? PDF_TARGET_PRESETS[0]!;

function createInitialTarget(initialMaxKb?: number): PdfTargetSpec {
  if (initialMaxKb && Number.isFinite(initialMaxKb) && initialMaxKb > 0) {
    const matched = PDF_TARGET_PRESETS.find((preset) => preset.kbValue === initialMaxKb);
    if (matched) {
      return {
        mode: 'max',
        maxBytes: matched.maxBytes,
        kbValue: matched.kbValue,
        unit: matched.unit,
      };
    }
    return {
      mode: 'max',
      maxBytes: kbToMaxBytes(initialMaxKb),
      kbValue: initialMaxKb,
      unit: 'kb',
    };
  }
  return {
    mode: 'max',
    maxBytes: DEFAULT_PRESET.maxBytes,
    kbValue: DEFAULT_PRESET.kbValue,
    unit: DEFAULT_PRESET.unit,
  };
}

const DEFAULT_GUARDS: PdfGuardsState = {
  confirmBreakSignatures: false,
  allowFlattenForms: false,
  allowDropAttachments: false,
  allowGhostscriptDownload: true,
};

function isUnlockedOpenPassword(analysis: PdfAnalysis | null): boolean {
  return Boolean(
    analysis &&
      analysis.encryption.kind === 'open-password' &&
      analysis.pageCount > 0 &&
      analysis.diagnostics.some((d) => d.code === 'pdf-unlocked-output'),
  );
}

export interface PdfRouteProps {
  initialMaxKb?: number;
  seoRouteId?: SeoRouteId;
}

export function PdfRoute({ initialMaxKb, seoRouteId }: PdfRouteProps) {
  const { dict, formatPdfError } = useI18n();
  const { setWorkActive, markCompressionSuccess } = useWorkStatus();
  const location = useLocation();
  const navigate = useNavigate();
  const processor = usePdfProcessor();

  const seoEntry = seoRouteId ? dict.seo[seoRouteId] : undefined;

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [target, setTarget] = useState<PdfTargetSpec>(() => {
    const queryTarget = parsePdfQueryTarget(location.search);
    if (queryTarget) {
      const matched = PDF_TARGET_PRESETS.find((preset) => preset.kbValue === queryTarget.kbValue);
      return matched
        ? {
            mode: 'max',
            maxBytes: matched.maxBytes,
            kbValue: matched.kbValue,
            unit: matched.unit,
          }
        : {
            mode: 'max',
            maxBytes: queryTarget.maxBytes,
            kbValue: queryTarget.kbValue,
            unit: queryTarget.unit,
          };
    }
    return createInitialTarget(initialMaxKb);
  });
  const [guards, setGuards] = useState<PdfGuardsState>(DEFAULT_GUARDS);
  const [shareHintVisible, setShareHintVisible] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  // Transient ref only (never React state, never stored or logged); cleared on file change, reset, or unmount.
  const transientPasswordRef = useRef<string | undefined>(undefined);
  const sharedConsumedRef = useRef(false);

  const isWorking = processor.busy || processor.compareLoading;
  useActiveWorkGuards(isWorking);

  useEffect(() => {
    setWorkActive('pdf', isWorking);
    return () => {
      setWorkActive('pdf', false);
    };
  }, [isWorking, setWorkActive]);

  useEffect(() => {
    if (processor.result) {
      markCompressionSuccess();
    }
  }, [processor.result, markCompressionSuccess]);

  useEffect(() => {
    document.title = seoEntry ? seoEntry.title : dict.hero.pageTitlePdf;
    const description = seoEntry ? seoEntry.description : dict.pdf.body;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'description');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', description);
  }, [seoEntry, dict.hero.pageTitlePdf, dict.pdf.body]);

  useEffect(() => {
    setShareHintVisible(isShareTargetLikelySupported());
    return () => {
      transientPasswordRef.current = undefined;
    };
  }, []);

  const handleSelectFile = useCallback(
    (file: File) => {
      transientPasswordRef.current = undefined;
      setSelectedFile(file);
      setGuards(DEFAULT_GUARDS);
      void processor.analyze(file, target);
    },
    [processor, target],
  );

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

    void consumeSharedFiles('pdf').then((files) => {
      const file = files[0];
      if (file) {
        setShareNotice(dict.shareTarget.receivedPdf);
        handleSelectFile(file);
      } else {
        setShareNotice(dict.shareTarget.emptyOrWrongType);
      }
    });
  }, [
    location.search,
    location.pathname,
    location.hash,
    navigate,
    handleSelectFile,
    dict.shareTarget.receivedPdf,
    dict.shareTarget.emptyOrWrongType,
  ]);

  const handleUnlock = useCallback(
    async (password: string) => {
      if (!selectedFile) return;
      transientPasswordRef.current = undefined;
      const unlocked = await processor.analyze(selectedFile, target, password);
      if (
        unlocked &&
        unlocked.pageCount > 0 &&
        !unlocked.diagnostics.some((d) => d.code === 'pdf-wrong-password')
      ) {
        transientPasswordRef.current = password;
      }
    },
    [processor, selectedFile, target],
  );

  const signaturesBlocked = Boolean(
    (processor.analysis?.signatures.present ||
      processor.analysis?.forms.hasSignatureFields) &&
      !guards.confirmBreakSignatures,
  );

  const handleCompress = useCallback(async () => {
    if (!selectedFile || signaturesBlocked) return;
    const pw = transientPasswordRef.current;
    await processor.compress(
      selectedFile,
      {
        target,
        qualityPreset: 'balanced',
        stripMetadata: true,
        safeAsciiFilename: true,
        confirmBreakSignatures: guards.confirmBreakSignatures,
        allowFlattenForms: guards.allowFlattenForms,
        allowDropAttachments: guards.allowDropAttachments,
        allowGhostscriptDownload: guards.allowGhostscriptDownload,
        allowMrc: true,
        // HARD default false — Engine 5 runs ONLY via explicit `handleRasterizeSmallest`.
        allowRasterizeSmallest: false,
      },
      pw,
      processor.analysis ?? undefined,
    );
  }, [processor, selectedFile, signaturesBlocked, target, guards]);

  const handleRasterizeSmallest = useCallback(async () => {
    if (!selectedFile || signaturesBlocked) return;
    const pw = transientPasswordRef.current;
    await processor.compress(
      selectedFile,
      {
        target,
        qualityPreset: 'smallest',
        stripMetadata: true,
        safeAsciiFilename: true,
        confirmBreakSignatures: guards.confirmBreakSignatures,
        allowFlattenForms: guards.allowFlattenForms,
        allowDropAttachments: guards.allowDropAttachments,
        allowGhostscriptDownload: guards.allowGhostscriptDownload,
        allowMrc: true,
        allowRasterizeSmallest: true,
      },
      pw,
      processor.analysis ?? undefined,
    );
  }, [processor, selectedFile, signaturesBlocked, target, guards]);

  const handleDownload = useCallback(() => {
    if (!processor.result) return;
    triggerDownload(
      processor.result.bytes,
      processor.result.outputFilename,
      'application/pdf',
    );
  }, [processor.result]);

  const canShare = useMemo(() => {
    if (!processor.result || typeof File !== 'function') return false;
    try {
      const f = new File([processor.result.bytes], processor.result.outputFilename, {
        type: 'application/pdf',
      });
      return canShareFile(f);
    } catch {
      return false;
    }
  }, [processor.result]);

  const handleShare = useCallback(() => {
    if (!processor.result) return;
    const f = new File([processor.result.bytes], processor.result.outputFilename, {
      type: 'application/pdf',
    });
    void shareFile(f);
  }, [processor.result]);

  const handleRequestComparePage = useCallback(
    (pageIndex: number) => {
      if (!selectedFile) return;
      void processor.renderComparePage(
        selectedFile,
        pageIndex,
        1000,
        transientPasswordRef.current,
      );
    },
    [processor, selectedFile],
  );

  const handleReset = useCallback(() => {
    transientPasswordRef.current = undefined;
    setSelectedFile(null);
    setGuards(DEFAULT_GUARDS);
    processor.reset();
  }, [processor]);

  const unlockedOpenPw = isUnlockedOpenPassword(processor.analysis);
  const guardsAnalysis = useMemo(() => {
    if (!processor.analysis || !unlockedOpenPw) return processor.analysis;
    return {
      ...processor.analysis,
      encryption: {
        ...processor.analysis.encryption,
        kind: 'none' as const,
      },
    };
  }, [processor.analysis, unlockedOpenPw]);

  const encryptionErrorCode = useMemo(() => {
    if (
      processor.analysis?.encryption.kind === 'open-password' &&
      processor.analysis.pageCount === 0 &&
      processor.analysis.diagnostics.some((d) => d.code === 'pdf-wrong-password')
    ) {
      return 'wrong-password' as const;
    }
    if (
      processor.error?.code === 'password-required' ||
      processor.error?.code === 'wrong-password' ||
      processor.error?.code === 'restrictions-only'
    ) {
      return processor.error.code;
    }
    return null;
  }, [processor.analysis, processor.error]);

  const showErrorBanner =
    processor.error &&
    processor.error.code !== 'cancelled' &&
    !(
      (processor.error.code === 'password-required' ||
        processor.error.code === 'wrong-password' ||
        processor.error.code === 'restrictions-only') &&
      processor.analysis
    );

  return (
    <main className="page-stack">
      <div className="hero-block">
        <h1 id="content" tabIndex={-1}>
          {seoEntry ? seoEntry.headline : dict.pdf.pageTitle}
        </h1>
        <p className="hero-subhead">{seoEntry ? seoEntry.subhead : dict.pdf.body}</p>
      </div>

      {shareNotice && (
        <div className="notice notice--info" role="status">
          <Info className="notice-icon" aria-hidden="true" />
          <p>{shareNotice}</p>
        </div>
      )}

      <div className="workspace-grid">
        <div className="workspace-primary page-stack">
          <PdfDropzone
            onFile={handleSelectFile}
            isMobile={processor.isMobile}
            maxBytes={processor.maxBytes}
            disabled={processor.busy}
            selectedFilename={selectedFile?.name}
            selectedBytes={selectedFile?.size}
          />

          {shareHintVisible && !selectedFile && (
            <p className="muted-text">{dict.shareTarget.hint}</p>
          )}

          {showErrorBanner && processor.error && (
            <div className="notice notice--error mascot-state-row" role="alert">
              <MascotArt variant="error" size="sm" />
              <div className="mascot-state-text">
                <AlertTriangle className="notice-icon" aria-hidden="true" />
                <p>
                  {formatPdfError(processor.error.code, {
                    ...(processor.error.detail ? { detail: processor.error.detail } : {}),
                  })}
                </p>
              </div>
            </div>
          )}

          {processor.busy && (
            <PdfProgressPanel
              stage={processor.progressStage}
              update={processor.progressUpdate}
              onCancel={processor.cancel}
              cancelling={processor.cancelling}
            />
          )}

          {selectedFile && processor.analysis && (
            <PdfAnalysisPanel
              analysis={processor.analysis}
              target={target}
              allowDropAttachments={guards.allowDropAttachments}
            />
          )}

          {processor.result && (
            <PdfResultPanel
              result={processor.result}
              target={target}
              canShare={canShare}
              onDownload={handleDownload}
              onShare={canShare ? handleShare : undefined}
              onRasterizeSmallest={() => void handleRasterizeSmallest()}
              onRequestComparePage={selectedFile ? handleRequestComparePage : undefined}
              comparePage={processor.comparePage}
              compareLoading={processor.compareLoading}
              compareError={processor.compareError}
              pageCount={processor.analysis?.pageCount}
              onReset={handleReset}
              busy={processor.busy}
            />
          )}

          {!selectedFile && !processor.busy && !processor.result && (
            <div className="mascot-empty-row">
              <MascotArt variant="empty-state" lazy />
              <p className="muted-text">{dict.pdf.dropzone.formatsHint}</p>
            </div>
          )}
        </div>

        <div className="workspace-sidebar page-stack">
          <PdfTargetPicker
            value={target}
            onChange={setTarget}
            disabled={processor.busy}
          />

          {selectedFile && processor.analysis && (
            <PdfGuardsPanel
              analysis={guardsAnalysis}
              encryptionErrorCode={encryptionErrorCode}
              guards={guards}
              onChangeGuards={setGuards}
              onUnlock={(pw) => void handleUnlock(pw)}
              onCompress={() => void handleCompress()}
              unlocking={processor.busy && processor.busyKind === 'analyze'}
              disabled={processor.busy}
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
    </main>
  );
}
