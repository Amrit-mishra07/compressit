import { useId } from 'react';
import type { FitMode, ImageOutputFormat, QualityPresetId, ResizeSpec } from '../types';
import { useI18n } from '../i18n';
import { SelectField } from './SelectField';

export type OutputFormatChoice = 'auto' | ImageOutputFormat;

export interface QualityControlsState {
  qualityPreset: QualityPresetId;
  makeItUnder: boolean;
  outputFormat: OutputFormatChoice;
  resize: ResizeSpec;
  stripMetadata: boolean;
  grayscale: boolean;
  safeAsciiFilename: boolean;
}

export interface QualityControlsProps {
  value: QualityControlsState;
  onChange: (next: QualityControlsState) => void;
  hasRule?: boolean;
  ruleLockedFormat?: boolean;
  ruleLockedDimensions?: boolean;
}

export function QualityControls({
  value,
  onChange,
  hasRule = false,
  ruleLockedFormat = false,
  ruleLockedDimensions = false,
}: QualityControlsProps) {
  const { dict } = useI18n();
  const formatId = useId();

  const qualityOptions: readonly {
    id: QualityPresetId;
    title: string;
    hint: string;
  }[] = [
    { id: 'smallest', title: dict.quality.smallest, hint: dict.quality.smallestHint },
    { id: 'balanced', title: dict.quality.balanced, hint: dict.quality.balancedHint },
    { id: 'sharpest', title: dict.quality.sharpest, hint: dict.quality.sharpestHint },
  ];
  const resizeModeId = useId();
  const fitModeId = useId();
  const widthPxId = useId();
  const heightPxId = useId();
  const widthCmId = useId();
  const heightCmId = useId();
  const dpiId = useId();

  const update = <K extends keyof QualityControlsState>(
    key: K,
    nextVal: QualityControlsState[K],
  ) => {
    onChange({ ...value, [key]: nextVal });
  };

  const updateResize = (patch: Partial<ResizeSpec>) => {
    onChange({ ...value, resize: { ...value.resize, ...patch } });
  };

  return (
    <section className="panel-card" aria-labelledby="quality-heading">
      <h2 id="quality-heading" className="panel-title">
        {dict.quality.heading}
      </h2>

      <fieldset className="field-fieldset">
        <legend className="field-legend">{dict.quality.presetLegend}</legend>
        <div className="preset-grid" role="group" aria-label={dict.quality.presetLegend}>
          {qualityOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className="preset-option"
              aria-pressed={value.qualityPreset === option.id}
              onClick={() => update('qualityPreset', option.id)}
            >
              <span className="preset-option-title">{option.title}</span>
              <span className="preset-option-hint">{option.hint}</span>
            </button>
          ))}
        </div>
        {hasRule && value.makeItUnder && (
          <p className="muted-text">{dict.quality.presetOverriddenByRule}</p>
        )}
      </fieldset>

      {hasRule && (
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={value.makeItUnder}
            onChange={(event) => update('makeItUnder', event.target.checked)}
          />
          <span>
            {dict.quality.makeItUnder} — <span className="muted-text">{dict.quality.makeItUnderHint}</span>
          </span>
        </label>
      )}

      <div className="form-grid">
        <div className="field-group">
          <label className="field-label" htmlFor={formatId}>
            {dict.quality.outputFormatLabel}
          </label>
          <SelectField
            id={formatId}
            value={value.outputFormat}
            disabled={ruleLockedFormat}
            onChange={(nextVal) => update('outputFormat', nextVal as OutputFormatChoice)}
            options={[
              {
                value: 'auto',
                label: dict.quality.formatAuto,
                description: dict.quality.formatAutoDesc,
              },
              {
                value: 'jpeg',
                label: dict.quality.formatJpeg,
                description: dict.quality.formatJpegDesc,
              },
              {
                value: 'png',
                label: dict.quality.formatPng,
                description: dict.quality.formatPngDesc,
              },
              {
                value: 'webp',
                label: dict.quality.formatWebp,
                description: dict.quality.formatWebpDesc,
              },
            ]}
          />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor={resizeModeId}>
            {dict.quality.resizeLegend}
          </label>
          <SelectField
            id={resizeModeId}
            value={value.resize.mode}
            disabled={ruleLockedDimensions}
            onChange={(nextVal) => updateResize({ mode: nextVal as ResizeSpec['mode'] })}
            options={[
              {
                value: 'none',
                label: dict.quality.resizeNone,
                description: dict.quality.resizeNoneDesc,
              },
              {
                value: 'px',
                label: dict.quality.resizePx,
                description: dict.quality.resizePxDesc,
              },
              {
                value: 'cm-dpi',
                label: dict.quality.resizeCm,
                description: dict.quality.resizeCmDesc,
              },
            ]}
          />
        </div>
      </div>

      {value.resize.mode !== 'none' && (
        <div className="field-group">
          {value.resize.mode === 'px' ? (
            <div className="form-grid tabular-nums">
              <div className="field-group">
                <label className="field-label" htmlFor={widthPxId}>
                  {dict.presets.widthPxLabel}
                </label>
                <input
                  id={widthPxId}
                  className="text-input"
                  type="number"
                  min={1}
                  max={16384}
                  disabled={ruleLockedDimensions}
                  value={value.resize.widthPx ?? ''}
                  onChange={(event) =>
                    updateResize({
                      widthPx: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor={heightPxId}>
                  {dict.presets.heightPxLabel}
                </label>
                <input
                  id={heightPxId}
                  className="text-input"
                  type="number"
                  min={1}
                  max={16384}
                  disabled={ruleLockedDimensions}
                  value={value.resize.heightPx ?? ''}
                  onChange={(event) =>
                    updateResize({
                      heightPx: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </div>
            </div>
          ) : (
            <div className="form-grid tabular-nums">
              <div className="field-group">
                <label className="field-label" htmlFor={widthCmId}>
                  {dict.presets.widthCmLabel}
                </label>
                <input
                  id={widthCmId}
                  className="text-input"
                  type="number"
                  min={0.1}
                  step="0.1"
                  value={value.resize.widthCm ?? ''}
                  onChange={(event) =>
                    updateResize({
                      widthCm: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor={heightCmId}>
                  {dict.presets.heightCmLabel}
                </label>
                <input
                  id={heightCmId}
                  className="text-input"
                  type="number"
                  min={0.1}
                  step="0.1"
                  value={value.resize.heightCm ?? ''}
                  onChange={(event) =>
                    updateResize({
                      heightCm: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor={dpiId}>
                  {dict.presets.dpiLabel}
                </label>
                <input
                  id={dpiId}
                  className="text-input"
                  type="number"
                  min={36}
                  max={1200}
                  value={value.resize.dpi ?? 200}
                  onChange={(event) =>
                    updateResize({
                      dpi: event.target.value ? Number(event.target.value) : undefined,
                    })
                  }
                />
              </div>
            </div>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor={fitModeId}>
              {dict.quality.fitModeLabel}
            </label>
            <SelectField
              id={fitModeId}
              value={value.resize.fit}
              onChange={(nextVal) => updateResize({ fit: nextVal as FitMode })}
              options={[
                {
                  value: 'contain',
                  label: dict.quality.fitContain,
                  description: dict.quality.fitContainDesc,
                },
                {
                  value: 'pad',
                  label: dict.quality.fitPad,
                  description: dict.quality.fitPadDesc,
                },
                {
                  value: 'crop',
                  label: dict.quality.fitCrop,
                  description: dict.quality.fitCropDesc,
                },
                {
                  value: 'stretch',
                  label: dict.quality.fitStretch,
                  description: dict.quality.fitStretchDesc,
                },
              ]}
            />
          </div>
        </div>
      )}

      <div className="field-group">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={value.stripMetadata}
            onChange={(event) => update('stripMetadata', event.target.checked)}
          />
          <span>{dict.quality.stripMetadata}</span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={value.grayscale}
            onChange={(event) => update('grayscale', event.target.checked)}
          />
          <span>{dict.quality.grayscale}</span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={value.safeAsciiFilename}
            onChange={(event) => update('safeAsciiFilename', event.target.checked)}
          />
          <span>{dict.quality.safeAsciiFilename}</span>
        </label>
      </div>
    </section>
  );
}
