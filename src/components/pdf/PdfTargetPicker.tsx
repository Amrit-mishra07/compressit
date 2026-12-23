import { useId, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { PdfTargetSpec } from '../../types/pdf';
import {
  computeTargetBand,
  formatBytes,
  kbToMaxBytes,
  kbToMinBytes,
} from '../../core/bytes';
import { PDF_TARGET_PRESETS } from '../../pdf/constants';
import { useI18n } from '../../i18n';

export interface PdfTargetPickerProps {
  value: PdfTargetSpec;
  onChange: (target: PdfTargetSpec) => void;
  disabled?: boolean;
}

function formatByteInteger(bytes: number): string {
  return Math.max(0, Math.round(bytes)).toLocaleString('en-US');
}

function initialKbFromTarget(value: PdfTargetSpec): { minKb: string; maxKb: string } {
  if (value.mode === 'range') {
    const minKb = value.minKb ?? Math.floor(value.minBytes / 1024);
    const maxKb = value.maxKb ?? Math.round(value.maxBytes / 1000);
    return { minKb: minKb > 0 ? String(minKb) : '', maxKb: maxKb > 0 ? String(maxKb) : '200' };
  }
  if (value.mode === 'max') {
    const maxKb = value.kbValue ?? Math.round(value.maxBytes / 1000);
    return { minKb: '', maxKb: maxKb > 0 ? String(maxKb) : '200' };
  }
  return { minKb: '', maxKb: '200' };
}

export function PdfTargetPicker({ value, onChange, disabled = false }: PdfTargetPickerProps) {
  const { dict, formatTemplate } = useI18n();
  const minId = useId();
  const maxId = useId();
  const rangeToggleId = useId();

  const initial = initialKbFromTarget(value);
  const [showCustom, setShowCustom] = useState(() => {
    if (value.mode === 'range') return true;
    if (value.mode === 'max') {
      return !PDF_TARGET_PRESETS.some((preset) => preset.maxBytes === value.maxBytes);
    }
    return false;
  });
  const [useRange, setUseRange] = useState(value.mode === 'range');
  const [minKbInput, setMinKbInput] = useState(initial.minKb);
  const [maxKbInput, setMaxKbInput] = useState(initial.maxKb);

  const activePresetId =
    value.mode === 'max' && !showCustom
      ? PDF_TARGET_PRESETS.find((preset) => preset.maxBytes === value.maxBytes)?.id ?? null
      : null;

  const isCustomActive = showCustom || (value.mode === 'range') || (
    value.mode === 'max' &&
    !PDF_TARGET_PRESETS.some((preset) => preset.maxBytes === value.maxBytes)
  );

  const emitFromInputs = (nextMinStr: string, nextMaxStr: string, rangeEnabled: boolean) => {
    const rawMax = Number(nextMaxStr);
    if (!Number.isFinite(rawMax) || rawMax <= 0) return;
    const maxBytes = kbToMaxBytes(rawMax);
    if (maxBytes <= 0) return;

    if (rangeEnabled) {
      const rawMin = Number(nextMinStr);
      const minBytes =
        nextMinStr.trim().length > 0 && Number.isFinite(rawMin) && rawMin > 0
          ? kbToMinBytes(rawMin)
          : 0;
      onChange({
        mode: 'range',
        minBytes,
        maxBytes,
        ...(nextMinStr.trim().length > 0 && Number.isFinite(rawMin) && rawMin > 0
          ? { minKb: rawMin }
          : {}),
        maxKb: rawMax,
      });
      return;
    }

    onChange({
      mode: 'max',
      maxBytes,
      kbValue: rawMax,
      unit: rawMax >= 1000 && rawMax % 1000 === 0 ? 'mb' : 'kb',
    });
  };

  const handleSelectPreset = (presetId: string) => {
    const preset = PDF_TARGET_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setShowCustom(false);
    setUseRange(false);
    setMinKbInput('');
    setMaxKbInput(String(preset.kbValue));
    onChange({
      mode: 'max',
      maxBytes: preset.maxBytes,
      kbValue: preset.kbValue,
      unit: preset.unit,
    });
  };

  const handleToggleCustom = () => {
    const current = initialKbFromTarget(value);
    const nextMin = minKbInput || current.minKb;
    const nextMax = maxKbInput || current.maxKb;
    setShowCustom(true);
    setMinKbInput(nextMin);
    setMaxKbInput(nextMax);
    if (value.mode === 'none') {
      emitFromInputs(nextMin, nextMax, useRange);
    }
  };

  const handleNoLimit = () => {
    setShowCustom(false);
    setUseRange(false);
    onChange({ mode: 'none' });
  };

  const handleRangeToggle = (checked: boolean) => {
    setUseRange(checked);
    if (checked && minKbInput.trim() === '') {
      const rawMax = Number(maxKbInput);
      const suggestedMin =
        Number.isFinite(rawMax) && rawMax > 20 ? Math.max(10, Math.floor(rawMax * 0.5)) : 10;
      const nextMin = String(suggestedMin);
      setMinKbInput(nextMin);
      emitFromInputs(nextMin, maxKbInput, true);
      return;
    }
    emitFromInputs(minKbInput, maxKbInput, checked);
  };

  const targetBand =
    value.mode === 'none'
      ? null
      : computeTargetBand({
          maxBytes: value.maxBytes,
          minBytes: value.mode === 'range' ? value.minBytes : 0,
        });

  return (
    <section className="panel-card" aria-labelledby="pdf-target-heading">
      <div className="panel-header">
        <h2 id="pdf-target-heading" className="panel-title">
          {dict.pdf.target.heading}
        </h2>
        <span className="muted-text">{dict.presets.disclaimer}</span>
      </div>

      <div className="chip-row" role="group" aria-label={dict.pdf.target.presetsLabel}>
        {PDF_TARGET_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="chip-btn tabular-nums"
            aria-pressed={activePresetId === preset.id}
            disabled={disabled}
            onClick={() => handleSelectPreset(preset.id)}
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          className="chip-btn"
          aria-pressed={isCustomActive}
          disabled={disabled}
          onClick={handleToggleCustom}
        >
          {dict.pdf.target.customButton}
        </button>
        <button
          type="button"
          className="chip-btn"
          aria-pressed={value.mode === 'none'}
          disabled={disabled}
          onClick={handleNoLimit}
        >
          {dict.pdf.target.noLimitButton}
        </button>
      </div>

      {isCustomActive && (
        <div className="pdf-target-custom">
          <label className="checkbox-row" htmlFor={rangeToggleId}>
            <input
              id={rangeToggleId}
              type="checkbox"
              checked={useRange}
              disabled={disabled}
              onChange={(event) => handleRangeToggle(event.target.checked)}
            />
            <span>{dict.pdf.target.rangeToggle}</span>
          </label>

          <div className="form-grid">
            {useRange && (
              <div className="field-group">
                <label className="field-label" htmlFor={minId}>
                  {dict.pdf.target.minKbLabel}
                </label>
                <input
                  id={minId}
                  className="text-input tabular-nums"
                  type="number"
                  min={1}
                  step="any"
                  inputMode="decimal"
                  value={minKbInput}
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.target.value;
                    setMinKbInput(next);
                    emitFromInputs(next, maxKbInput, true);
                  }}
                />
              </div>
            )}

            <div className="field-group">
              <label className="field-label" htmlFor={maxId}>
                {dict.pdf.target.maxKbLabel}
              </label>
              <input
                id={maxId}
                className="text-input tabular-nums"
                type="number"
                min={1}
                step="any"
                inputMode="decimal"
                value={maxKbInput}
                disabled={disabled}
                onChange={(event) => {
                  const next = event.target.value;
                  setMaxKbInput(next);
                  emitFromInputs(minKbInput, next, useRange);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {value.mode === 'none' ? (
        <p className="muted-text">{dict.pdf.target.noLimitNote}</p>
      ) : (
        targetBand && (
          <>
            <p className="pdf-target-summary tabular-nums">
              {value.mode === 'range'
                ? formatTemplate(dict.pdf.target.activeSummaryRange, {
                    min: formatBytes(value.minBytes),
                    max: formatBytes(value.maxBytes),
                  })
                : formatTemplate(dict.pdf.target.activeSummaryMax, {
                    max: formatBytes(value.maxBytes),
                  })}
            </p>

            {targetBand.kbWindowConflict ? (
              <div className="notice notice--warn" role="alert">
                <AlertTriangle className="notice-icon" aria-hidden="true" />
                <p className="tabular-nums">
                  {formatTemplate(dict.pdf.target.conflictWarning, {
                    minBytes: formatByteInteger(targetBand.minBytes),
                    maxBytes: formatByteInteger(targetBand.maxBytes),
                  })}
                </p>
              </div>
            ) : (
              <div className="notice notice--info" role="note">
                <Info className="notice-icon" aria-hidden="true" />
                <p className="tabular-nums">
                  {value.mode === 'range'
                    ? formatTemplate(dict.pdf.target.safetyWindow, {
                        minBytes: formatByteInteger(value.minBytes),
                        maxBytes: formatByteInteger(value.maxBytes),
                      })
                    : formatTemplate(dict.pdf.target.safetyCeiling, {
                        maxBytes: formatByteInteger(value.maxBytes),
                      })}
                </p>
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}
