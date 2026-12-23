import { useId, useMemo, useState } from 'react';
import { AlertTriangle, Check, ExternalLink, Info } from 'lucide-react';
import type { DocKind, FormRule, ParsedRuleResult, PresetRule, SupportedFormat } from '../types';
import { formatBytes, kbToMaxBytes, kbToMinBytes } from '../core/bytes';
import { parseRequirementText } from '../core/parser';
import { PRESETS, PRESET_GROUPS, getPresetById } from '../data/presets';
import { useI18n } from '../i18n';
import { SelectField } from './SelectField';
import type { SelectFieldGroup } from './SelectField';

export interface RulePanelProps {
  activeRule: FormRule | undefined;
  selectedPresetId: string | null;
  sourceRuleName?: string;
  onSelectPreset: (preset: PresetRule) => void;
  onApplyCustomRule: (
    rule: FormRule,
    sourceLabel: string,
    docKind?: DocKind,
    allowBinarize?: boolean,
  ) => void;
  onClearRule: () => void;
}

const QUICK_TARGETS: readonly { label: string; maxKb: number }[] = [
  { label: '20 KB', maxKb: 20 },
  { label: '50 KB', maxKb: 50 },
  { label: '100 KB', maxKb: 100 },
  { label: '200 KB', maxKb: 200 },
  { label: '500 KB', maxKb: 500 },
  { label: '1 MB', maxKb: 1000 },
];

type DimMode = 'none' | 'px' | 'cm';

const IMAGE_FORMATS: readonly SupportedFormat[] = ['jpeg', 'png', 'webp'];

export function RulePanel({
  activeRule,
  selectedPresetId,
  sourceRuleName,
  onSelectPreset,
  onApplyCustomRule,
  onClearRule,
}: RulePanelProps) {
  const {
    dict,
    formatDiagnostic,
    formatTemplate,
    getPresetGroupLabel,
    getPresetLabel,
  } = useI18n();
  const selectId = useId();
  const pasteId = useId();
  const minKbId = useId();
  const maxKbId = useId();
  const dimModeId = useId();
  const widthPxId = useId();
  const heightPxId = useId();
  const widthCmId = useId();
  const heightCmId = useId();
  const dpiId = useId();
  const bgId = useId();

  const [pasteText, setPasteText] = useState('');
  const [parsed, setParsed] = useState<ParsedRuleResult | null>(null);

  const [showCustom, setShowCustom] = useState(false);
  const [minKbInput, setMinKbInput] = useState('');
  const [maxKbInput, setMaxKbInput] = useState('100');
  const [dimMode, setDimMode] = useState<DimMode>('none');
  const [widthPxInput, setWidthPxInput] = useState('');
  const [heightPxInput, setHeightPxInput] = useState('');
  const [widthCmInput, setWidthCmInput] = useState('');
  const [heightCmInput, setHeightCmInput] = useState('');
  const [dpiInput, setDpiInput] = useState('200');
  const [formats, setFormats] = useState<SupportedFormat[]>(['jpeg']);
  const [grayscale, setGrayscale] = useState(false);
  const [background, setBackground] = useState('#FFFFFF');

  const presetGroups = useMemo<SelectFieldGroup[]>(
    () =>
      PRESET_GROUPS.map((group) => ({
        id: group.id,
        label: getPresetGroupLabel(group.labelKey),
        options: PRESETS.filter((preset) => preset.group === group.id).map((preset) => ({
          value: preset.id,
          label: getPresetLabel(preset.labelKey),
          description: dict.presets.descriptions[preset.labelKey],
        })),
      })),
    [dict.presets.descriptions, getPresetGroupLabel, getPresetLabel],
  );

  const selectedPreset = selectedPresetId ? getPresetById(selectedPresetId) : undefined;

  const computedFromCm = useMemo(() => {
    const wc = Number(widthCmInput);
    const hc = Number(heightCmInput);
    const dpi = Number(dpiInput);
    if (!Number.isFinite(wc) || !Number.isFinite(hc) || !Number.isFinite(dpi)) return null;
    if (wc <= 0 || hc <= 0 || dpi <= 0) return null;
    return {
      widthPx: Math.round((wc / 2.54) * dpi),
      heightPx: Math.round((hc / 2.54) * dpi),
      dpi: Math.round(dpi),
    };
  }, [widthCmInput, heightCmInput, dpiInput]);

  const parsedCustomMinBytes = minKbInput.trim() ? kbToMinBytes(Number(minKbInput)) : undefined;
  const parsedCustomMaxBytes = kbToMaxBytes(Number(maxKbInput) || 0);
  const customConflict =
    parsedCustomMinBytes !== undefined &&
    parsedCustomMaxBytes > 0 &&
    parsedCustomMinBytes > parsedCustomMaxBytes;

  const handlePresetChange = (value: string) => {
    if (value === '') {
      onClearRule();
      return;
    }
    if (value === '__custom__') {
      setShowCustom(true);
      return;
    }
    const preset = getPresetById(value);
    if (preset) {
      setParsed(null);
      setShowCustom(false);
      onSelectPreset(preset);
    }
  };

  const handleQuickTarget = (maxKb: number) => {
    const rule: FormRule = {
      maxBytes: kbToMaxBytes(maxKb),
      formats: ['jpeg', 'png', 'webp'],
    };
    setMaxKbInput(String(maxKb));
    setMinKbInput('');
    onApplyCustomRule(rule, maxKb === 1000 ? '1 MB' : `${maxKb} KB`, 'other', false);
  };

  const handleParse = () => {
    const trimmed = pasteText.trim();
    if (!trimmed) {
      setParsed(null);
      return;
    }
    setParsed(parseRequirementText(trimmed));
  };

  const handleConfirmParsed = () => {
    if (!parsed) return;
    const maxBytes = parsed.rule.maxBytes ?? activeRule?.maxBytes ?? kbToMaxBytes(100);
    const ruleFormats =
      parsed.rule.formats && parsed.rule.formats.length > 0
        ? parsed.rule.formats
        : activeRule?.formats ?? ['jpeg'];

    const rule: FormRule = {
      maxBytes,
      ...(parsed.rule.minBytes !== undefined ? { minBytes: parsed.rule.minBytes } : {}),
      ...(parsed.rule.widthPx !== undefined ? { widthPx: parsed.rule.widthPx } : {}),
      ...(parsed.rule.heightPx !== undefined ? { heightPx: parsed.rule.heightPx } : {}),
      formats: ruleFormats,
      ...(parsed.rule.dpi !== undefined ? { dpi: parsed.rule.dpi } : {}),
      ...(parsed.rule.grayscale !== undefined ? { grayscale: parsed.rule.grayscale } : {}),
      ...(parsed.rule.background !== undefined ? { background: parsed.rule.background } : {}),
    };

    onApplyCustomRule(rule, dict.presets.customOption, 'other', false);
    setParsed(null);
  };

  const handleToggleFormat = (fmt: SupportedFormat) => {
    setFormats((prev) => {
      if (prev.includes(fmt)) {
        const next = prev.filter((item) => item !== fmt);
        return next.length > 0 ? next : prev;
      }
      return [...prev, fmt];
    });
  };

  const handleApplyCustom = () => {
    const maxBytes = kbToMaxBytes(Number(maxKbInput));
    if (maxBytes <= 0) return;

    const minBytes = minKbInput.trim() ? kbToMinBytes(Number(minKbInput)) : undefined;
    let widthPx: number | undefined;
    let heightPx: number | undefined;
    let dpi: number | undefined;

    if (dimMode === 'px') {
      const w = Number(widthPxInput);
      const h = Number(heightPxInput);
      if (Number.isFinite(w) && w > 0) widthPx = Math.round(w);
      if (Number.isFinite(h) && h > 0) heightPx = Math.round(h);
    } else if (dimMode === 'cm' && computedFromCm) {
      widthPx = computedFromCm.widthPx;
      heightPx = computedFromCm.heightPx;
      dpi = computedFromCm.dpi;
    }

    const cleanBg = /^#[0-9a-fA-F]{6}$/.test(background.trim())
      ? background.trim().toUpperCase()
      : undefined;

    const rule: FormRule = {
      maxBytes,
      ...(minBytes !== undefined && minBytes > 0 ? { minBytes } : {}),
      ...(widthPx !== undefined ? { widthPx } : {}),
      ...(heightPx !== undefined ? { heightPx } : {}),
      formats: formats.length > 0 ? formats : ['jpeg'],
      ...(dpi !== undefined ? { dpi } : {}),
      ...(grayscale ? { grayscale: true } : {}),
      ...(cleanBg ? { background: cleanBg } : {}),
    };

    onApplyCustomRule(rule, dict.presets.customOption, 'other', false);
  };

  const activeMaxBytes = activeRule?.maxBytes;
  const activeSummaryParts: string[] = [];
  if (activeRule) {
    if (activeRule.minBytes !== undefined) {
      activeSummaryParts.push(
        `${formatBytes(activeRule.minBytes)}–${formatBytes(activeRule.maxBytes)}`,
      );
    } else {
      activeSummaryParts.push(`<= ${formatBytes(activeRule.maxBytes)}`);
    }
    if (activeRule.widthPx && activeRule.heightPx) {
      activeSummaryParts.push(`${activeRule.widthPx}×${activeRule.heightPx} px`);
    }
    if (activeRule.dpi) {
      activeSummaryParts.push(`${activeRule.dpi} DPI`);
    }
    activeSummaryParts.push(activeRule.formats.map((f) => f.toUpperCase()).join('/'));
  }

  return (
    <section className="panel-card" aria-labelledby="rule-panel-heading">
      <div className="panel-header">
        <h2 id="rule-panel-heading" className="panel-title">
          {dict.presets.selectorLabel}
        </h2>
        <span className="muted-text">{dict.presets.disclaimer}</span>
      </div>

      <p className="preset-help">{dict.presets.presetHelp}</p>

      <div className="field-group">
        <label className="visually-hidden" htmlFor={selectId}>
          {dict.presets.selectorLabel}
        </label>
        <SelectField
          id={selectId}
          value={selectedPresetId ?? (activeRule ? '__custom__' : '')}
          onChange={handlePresetChange}
          options={[
            {
              value: '',
              label: dict.presets.noneOption,
              description: dict.presets.noneOptionDesc,
            },
          ]}
          groups={presetGroups}
          trailingOptions={[
            {
              value: '__custom__',
              label: dict.presets.customOption,
              description: dict.presets.customOptionDesc,
            },
          ]}
        />
      </div>

      {selectedPreset?.sourceUrl && selectedPreset.verifiedOn && (
        <div className="notice notice--info" role="note">
          <Info className="notice-icon" aria-hidden="true" />
          <div className="notice-body">
            <p>
              {formatTemplate(dict.presets.verifiedNote, { date: selectedPreset.verifiedOn })}
            </p>
            <a
              href={selectedPreset.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-actions"
            >
              <span>{dict.presets.officialGuideLink}</span>
              <ExternalLink size={16} aria-hidden="true" />
            </a>
          </div>
        </div>
      )}

      {activeRule && (
        <div className="inline-actions tabular-nums">
          <span className="status-tag status-tag--fit">
            <Check size={14} aria-hidden="true" />
            <span>
              {formatTemplate(dict.presets.activeSummary, {
                summary: `${sourceRuleName ? `${sourceRuleName}: ` : ''}${activeSummaryParts.join(' · ')}`,
              })}
            </span>
          </span>
          <button type="button" className="btn btn-quiet" onClick={onClearRule}>
            {dict.presets.clearRule}
          </button>
        </div>
      )}

      {activeRule && (
        <p className="muted-text tabular-nums">
          {activeRule.minBytes !== undefined
            ? formatTemplate(dict.presets.kbSafetyNote, {
                min: activeRule.minBytes.toLocaleString('en-US'),
                max: activeRule.maxBytes.toLocaleString('en-US'),
              })
            : formatTemplate(dict.presets.kbSafetyMaxOnly, {
                max: activeRule.maxBytes.toLocaleString('en-US'),
              })}
        </p>
      )}

      <div className="field-group">
        <span className="field-label">{dict.presets.quickTargetsLabel}</span>
        <div className="chip-row" role="group" aria-label={dict.presets.quickTargetsLabel}>
          {QUICK_TARGETS.map((chip) => {
            const chipBytes = kbToMaxBytes(chip.maxKb);
            const isPressed =
              !selectedPresetId &&
              activeMaxBytes === chipBytes &&
              activeRule?.minBytes === undefined;
            return (
              <button
                key={chip.maxKb}
                type="button"
                className="chip-btn tabular-nums"
                aria-pressed={isPressed}
                onClick={() => handleQuickTarget(chip.maxKb)}
              >
                {chip.label}
              </button>
            );
          })}
          <button
            type="button"
            className="chip-btn"
            aria-pressed={showCustom}
            onClick={() => setShowCustom((prev) => !prev)}
          >
            {dict.presets.quickCustom}
          </button>
        </div>
      </div>

      <div className="details-panel">
        <div className="field-group">
          <label className="field-label" htmlFor={pasteId}>
            {dict.presets.pasteHeading}
          </label>
          <textarea
            id={pasteId}
            className="textarea-input"
            placeholder={dict.presets.pastePlaceholder}
            aria-label={dict.presets.pasteLabel}
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                handleParse();
              }
            }}
          />
          <div className="inline-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!pasteText.trim()}
              onClick={handleParse}
            >
              {dict.presets.parseButton}
            </button>
          </div>
        </div>

        {parsed && (
          <div className="parsed-confirm" role="region" aria-label={dict.presets.confirmTitle}>
            <div className="notice-body">
              <p className="notice-title">{dict.presets.confirmTitle}</p>
              <p className="muted-text">{dict.presets.confirmBody}</p>
            </div>

            {parsed.matchedClauses.length > 0 ? (
              <div className="field-group">
                <span className="field-label">{dict.presets.matchedLabel}</span>
                <ul className="tag-list">
                  {parsed.matchedClauses.map((clause) => (
                    <li key={clause} className="status-tag status-tag--fit tabular-nums">
                      <Check size={14} aria-hidden="true" />
                      <span>{clause}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="muted-text">{dict.presets.parsedNoMatch}</p>
            )}

            <p className="muted-text tabular-nums">
              {parsed.rule.minBytes !== undefined && parsed.rule.maxBytes !== undefined
                ? `${formatBytes(parsed.rule.minBytes)}–${formatBytes(parsed.rule.maxBytes)}`
                : parsed.rule.maxBytes !== undefined
                  ? `<= ${formatBytes(parsed.rule.maxBytes)}`
                  : ''}
              {parsed.rule.widthPx && parsed.rule.heightPx
                ? ` · ${parsed.rule.widthPx}×${parsed.rule.heightPx} px`
                : ''}
              {parsed.rule.dpi ? ` · ${parsed.rule.dpi} DPI` : ''}
              {parsed.rule.formats ? ` · ${parsed.rule.formats.map((f) => f.toUpperCase()).join('/')}` : ''}
            </p>

            {parsed.warnings.map((warning) => (
              <div key={warning.code} className="notice notice--warn" role="alert">
                <AlertTriangle className="notice-icon" aria-hidden="true" />
                <p>{formatDiagnostic(warning.code, warning.params)}</p>
              </div>
            ))}

            {parsed.unparsedHints.length > 0 && (
              <div className="field-group">
                <span className="field-label">{dict.presets.unparsedLabel}</span>
                <ul className="tag-list">
                  {parsed.unparsedHints.map((hint) => (
                    <li key={hint} className="status-tag status-tag--warn">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{hint}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="inline-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={parsed.kbWindowConflict}
                onClick={handleConfirmParsed}
              >
                {dict.presets.confirmApply}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setParsed(null)}>
                {dict.presets.confirmDiscard}
              </button>
            </div>
          </div>
        )}
      </div>

      {showCustom && (
        <fieldset className="details-panel field-fieldset">
          <legend className="field-legend">{dict.presets.customLegend}</legend>

          <div className="form-grid tabular-nums">
            <div className="field-group">
              <label className="field-label" htmlFor={minKbId}>
                {dict.presets.minKbLabel}
              </label>
              <input
                id={minKbId}
                className="text-input"
                type="number"
                min={0}
                step="any"
                value={minKbInput}
                onChange={(event) => setMinKbInput(event.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={maxKbId}>
                {dict.presets.maxKbLabel}
              </label>
              <input
                id={maxKbId}
                className="text-input"
                type="number"
                min={1}
                step="any"
                required
                value={maxKbInput}
                onChange={(event) => setMaxKbInput(event.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor={dimModeId}>
                {dict.presets.dimModeLabel}
              </label>
              <SelectField
                id={dimModeId}
                value={dimMode}
                onChange={(nextVal) => setDimMode(nextVal as DimMode)}
                options={[
                  {
                    value: 'none',
                    label: dict.presets.dimModeNone,
                    description: dict.presets.dimModeNoneDesc,
                  },
                  {
                    value: 'px',
                    label: dict.presets.dimModePx,
                    description: dict.presets.dimModePxDesc,
                  },
                  {
                    value: 'cm',
                    label: dict.presets.dimModeCm,
                    description: dict.presets.dimModeCmDesc,
                  },
                ]}
              />
            </div>
          </div>

          {customConflict && parsedCustomMinBytes !== undefined && (
            <div className="notice notice--warn" role="alert">
              <AlertTriangle className="notice-icon" aria-hidden="true" />
              <p>
                {formatDiagnostic('rule-kb-window-conflict', {
                  minBytes: parsedCustomMinBytes,
                  maxBytes: parsedCustomMaxBytes,
                })}
              </p>
            </div>
          )}

          {dimMode === 'px' && (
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
                  value={widthPxInput}
                  onChange={(event) => setWidthPxInput(event.target.value)}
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
                  value={heightPxInput}
                  onChange={(event) => setHeightPxInput(event.target.value)}
                />
              </div>
            </div>
          )}

          {dimMode === 'cm' && (
            <div className="field-group">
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
                    value={widthCmInput}
                    onChange={(event) => setWidthCmInput(event.target.value)}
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
                    value={heightCmInput}
                    onChange={(event) => setHeightCmInput(event.target.value)}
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
                    step={1}
                    value={dpiInput}
                    onChange={(event) => setDpiInput(event.target.value)}
                  />
                </div>
              </div>
              {computedFromCm && (
                <p className="muted-text tabular-nums">
                  {formatTemplate(dict.presets.computedPxHint, {
                    width: computedFromCm.widthPx,
                    height: computedFromCm.heightPx,
                    dpi: computedFromCm.dpi,
                  })}
                </p>
              )}
            </div>
          )}

          <div className="form-grid">
            <fieldset className="field-fieldset">
              <legend className="field-label">{dict.presets.formatsLegend}</legend>
              <div className="checkbox-group">
                {IMAGE_FORMATS.map((fmt) => (
                  <label key={fmt} className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={formats.includes(fmt)}
                      onChange={() => handleToggleFormat(fmt)}
                    />
                    <span>{fmt === 'jpeg' ? 'JPG' : fmt.toUpperCase()}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="field-group">
              <label className="field-label" htmlFor={bgId}>
                {dict.presets.backgroundLabel}
              </label>
              <input
                id={bgId}
                className="text-input"
                type="text"
                value={background}
                onChange={(event) => setBackground(event.target.value)}
              />
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={grayscale}
              onChange={(event) => setGrayscale(event.target.checked)}
            />
            <span>{dict.presets.grayscaleLabel}</span>
          </label>

          <div className="inline-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={customConflict || parsedCustomMaxBytes <= 0}
              onClick={handleApplyCustom}
            >
              {dict.presets.applyCustomButton}
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
