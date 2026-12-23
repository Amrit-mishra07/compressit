import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  KeyRound,
  Lock,
  Paperclip,
  ShieldAlert,
} from 'lucide-react';
import type { PdfAnalysis } from '../../types/pdf';
import { useI18n } from '../../i18n';

export interface PdfGuardsState {
  confirmBreakSignatures: boolean;
  allowFlattenForms: boolean;
  allowDropAttachments: boolean;
  allowGhostscriptDownload: boolean;
}

export interface PdfGuardsPanelProps {
  analysis: PdfAnalysis | null;
  encryptionErrorCode?: 'password-required' | 'wrong-password' | 'restrictions-only' | null;
  guards: PdfGuardsState;
  onChangeGuards: (next: PdfGuardsState) => void;
  onUnlock: (password: string) => void;
  onCompress: () => void;
  unlocking?: boolean;
  disabled?: boolean;
}

export function PdfGuardsPanel({
  analysis,
  encryptionErrorCode = null,
  guards,
  onChangeGuards,
  onUnlock,
  onCompress,
  unlocking = false,
  disabled = false,
}: PdfGuardsPanelProps) {
  const { dict, formatTemplate } = useI18n();
  const openPwId = useId();
  const ownerPwId = useId();
  const sigCheckId = useId();
  const formsCheckId = useId();
  const attachCheckId = useId();
  const gsCheckId = useId();

  // Strictly ephemeral React state — never persisted anywhere.
  const [openPassword, setOpenPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');

  const encKind = analysis?.encryption.kind;
  useEffect(() => {
    if (encKind !== 'open-password' && encryptionErrorCode !== 'password-required' && encryptionErrorCode !== 'wrong-password') {
      setOpenPassword('');
    }
    if (encKind !== 'restrictions-only' && encryptionErrorCode !== 'restrictions-only') {
      setOwnerPassword('');
    }
  }, [encKind, encryptionErrorCode]);

  useEffect(() => {
    return () => {
      setOpenPassword('');
      setOwnerPassword('');
    };
  }, []);

  const needsOpenPassword =
    encKind === 'open-password' ||
    encryptionErrorCode === 'password-required' ||
    encryptionErrorCode === 'wrong-password';

  const isRestrictionsOnly =
    !needsOpenPassword &&
    (encKind === 'restrictions-only' || encryptionErrorCode === 'restrictions-only');

  const wrongPassword = encryptionErrorCode === 'wrong-password';
  const hasSignatures = Boolean(
    analysis?.signatures.present || analysis?.forms.hasSignatureFields,
  );
  const hasForms = Boolean(analysis && analysis.forms.kind !== 'none');
  const hasXfa = Boolean(
    analysis && (analysis.forms.kind === 'xfa' || analysis.forms.kind === 'both'),
  );
  const hasAttachments = Boolean(
    analysis && (analysis.attachments.hasEmbeddedFiles || analysis.attachments.isPortfolio),
  );

  const signatureBlocked = hasSignatures && !guards.confirmBreakSignatures;
  const hasUncheckedProtection =
    signatureBlocked ||
    (hasForms && !guards.allowFlattenForms) ||
    (hasAttachments && !guards.allowDropAttachments);

  const permissions = analysis?.encryption.permissions;

  const handleOpenUnlockSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!openPassword || unlocking || disabled) return;
    onUnlock(openPassword);
  };

  const handleOwnerUnlockSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ownerPassword || unlocking || disabled) return;
    onUnlock(ownerPassword);
  };

  const updateGuard = (patch: Partial<PdfGuardsState>) => {
    onChangeGuards({ ...guards, ...patch });
  };

  return (
    <section className="panel-card" aria-labelledby="pdf-guards-heading">
      <div className="panel-header">
        <h2 id="pdf-guards-heading" className="panel-title">
          {dict.pdf.guards.heading}
        </h2>
      </div>

      {needsOpenPassword && (
        <div className="pdf-guard-box pdf-guard-box--warn">
          <div className="notice-body">
            <p className="notice-title">{dict.pdf.guards.openPasswordTitle}</p>
            <p className="muted-text">{dict.pdf.guards.openPasswordBody}</p>
          </div>

          <form className="pdf-guards-form" onSubmit={handleOpenUnlockSubmit}>
            <div className="pdf-guards-inline">
              <div className="field-group pdf-guards-input-wrap">
                <label className="field-label" htmlFor={openPwId}>
                  {dict.pdf.guards.openPasswordLabel}
                </label>
                <input
                  id={openPwId}
                  className="text-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={dict.pdf.guards.openPasswordPlaceholder}
                  value={openPassword}
                  disabled={unlocking || disabled}
                  onChange={(event) => setOpenPassword(event.target.value)}
                />
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={!openPassword || unlocking || disabled}
              >
                <KeyRound size={18} aria-hidden="true" />
                <span>
                  {unlocking ? dict.pdf.guards.unlockingButton : dict.pdf.guards.unlockButton}
                </span>
              </button>
            </div>

            {wrongPassword && (
              <div className="notice notice--error" role="alert">
                <AlertTriangle className="notice-icon" aria-hidden="true" />
                <p>{dict.pdf.guards.wrongPasswordError}</p>
              </div>
            )}

            <p className="muted-text">{dict.pdf.guards.unlockedOutputNote}</p>
          </form>
        </div>
      )}

      {isRestrictionsOnly && (
        <div className="pdf-guard-box">
          <div className="notice notice--info" role="note">
            <Lock className="notice-icon" aria-hidden="true" />
            <div className="notice-body">
              <p className="notice-title">{dict.pdf.guards.restrictionsTitle}</p>
              <p>{dict.pdf.guards.restrictionsBody}</p>
            </div>
          </div>

          {permissions && (
            <ul className="pdf-perm-list">
              {(
                [
                  [dict.pdf.guards.permPrint, permissions.print],
                  [dict.pdf.guards.permCopy, permissions.copy],
                  [dict.pdf.guards.permModify, permissions.modify],
                  [dict.pdf.guards.permAnnotate, permissions.annotate],
                ] as const
              ).map(([label, allowed]) => (
                <li
                  key={label}
                  className={`status-tag ${allowed ? 'status-tag--fit' : 'status-tag--warn'}`}
                >
                  {allowed ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Lock size={14} aria-hidden="true" />
                  )}
                  <span>
                    {label}: {allowed ? dict.pdf.guards.permAllowed : dict.pdf.guards.permRestricted}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <form className="pdf-guards-form" onSubmit={handleOwnerUnlockSubmit}>
            <div className="pdf-guards-inline">
              <div className="field-group pdf-guards-input-wrap">
                <label className="field-label" htmlFor={ownerPwId}>
                  {dict.pdf.guards.ownerPasswordLabel}
                </label>
                <input
                  id={ownerPwId}
                  className="text-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={dict.pdf.guards.openPasswordPlaceholder}
                  value={ownerPassword}
                  disabled={unlocking || disabled}
                  onChange={(event) => setOwnerPassword(event.target.value)}
                />
              </div>

              <button
                type="submit"
                className="btn btn-secondary"
                disabled={!ownerPassword || unlocking || disabled}
              >
                <KeyRound size={18} aria-hidden="true" />
                <span>
                  {unlocking ? dict.pdf.guards.unlockingButton : dict.pdf.guards.unlockButton}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {hasSignatures && (
        <div className="pdf-guard-box pdf-guard-box--warn">
          <div className="notice-body">
            <p className="notice-title dropzone-paste-line">
              <ShieldAlert size={16} aria-hidden="true" />
              <span>{dict.pdf.guards.signedTitle}</span>
            </p>
            <p className="muted-text">{dict.pdf.guards.signedBody}</p>
          </div>
          <label className="pdf-guard-check" htmlFor={sigCheckId}>
            <input
              id={sigCheckId}
              type="checkbox"
              checked={guards.confirmBreakSignatures}
              disabled={disabled}
              onChange={(event) =>
                updateGuard({ confirmBreakSignatures: event.target.checked })
              }
            />
            <span className="pdf-guard-check-copy">
              <span className="pdf-guard-check-title">
                {dict.pdf.guards.confirmBreakSignatures}
              </span>
            </span>
          </label>
        </div>
      )}

      {hasForms && (
        <div className="pdf-guard-box pdf-guard-box--warn">
          <div className="notice-body">
            <p className="notice-title">{dict.pdf.guards.formsTitle}</p>
            <p className="muted-text">{dict.pdf.guards.formsBody}</p>
            {hasXfa && <p className="muted-text">{dict.pdf.guards.xfaExtraBody}</p>}
          </div>
          <label className="pdf-guard-check" htmlFor={formsCheckId}>
            <input
              id={formsCheckId}
              type="checkbox"
              checked={guards.allowFlattenForms}
              disabled={disabled}
              onChange={(event) =>
                updateGuard({ allowFlattenForms: event.target.checked })
              }
            />
            <span className="pdf-guard-check-copy">
              <span className="pdf-guard-check-title">
                {dict.pdf.guards.allowFlattenForms}
              </span>
            </span>
          </label>
        </div>
      )}

      {hasAttachments && analysis && (
        <div className="pdf-guard-box pdf-guard-box--warn">
          <div className="notice-body">
            <p className="notice-title dropzone-paste-line">
              <Paperclip size={16} aria-hidden="true" />
              <span>{dict.pdf.guards.attachmentsTitle}</span>
            </p>
            <p className="muted-text tabular-nums">
              {formatTemplate(dict.pdf.guards.attachmentsBody, {
                count: analysis.attachments.embeddedFileCount,
              })}
            </p>
            {analysis.attachments.isPortfolio && (
              <p className="muted-text">{dict.pdf.guards.attachmentsPortfolioExtra}</p>
            )}
          </div>
          <label className="pdf-guard-check" htmlFor={attachCheckId}>
            <input
              id={attachCheckId}
              type="checkbox"
              checked={guards.allowDropAttachments}
              disabled={disabled}
              onChange={(event) =>
                updateGuard({ allowDropAttachments: event.target.checked })
              }
            />
            <span className="pdf-guard-check-copy">
              <span className="pdf-guard-check-title">
                {dict.pdf.guards.allowDropAttachments}
              </span>
            </span>
          </label>
        </div>
      )}

      <div className="pdf-guard-box">
        <label className="pdf-guard-check" htmlFor={gsCheckId}>
          <input
            id={gsCheckId}
            type="checkbox"
            checked={guards.allowGhostscriptDownload}
            disabled={disabled}
            onChange={(event) =>
              updateGuard({ allowGhostscriptDownload: event.target.checked })
            }
          />
          <span className="pdf-guard-check-copy">
            <span className="pdf-guard-check-title">{dict.pdf.guards.gsLabel}</span>
            <span className="muted-text">{dict.pdf.guards.gsHint}</span>
          </span>
        </label>
      </div>

      <div className="pdf-guards-footer">
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled || needsOpenPassword || unlocking || signatureBlocked}
          onClick={onCompress}
        >
          <span>{dict.pdf.guards.compressButton}</span>
        </button>

        {needsOpenPassword ? (
          <p className="muted-text">{dict.pdf.guards.compressHintLocked}</p>
        ) : signatureBlocked ? (
          <p className="muted-text">{dict.pdf.guards.compressHintSigned}</p>
        ) : (
          hasUncheckedProtection && (
            <p className="muted-text">{dict.pdf.guards.compressHintProtected}</p>
          )
        )}
      </div>
    </section>
  );
}
