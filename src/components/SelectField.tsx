import { createElement } from 'react';

export interface SelectFieldOption {
  value: string;
  label: string;
  description?: string;
}

export interface SelectFieldGroup {
  id: string;
  label: string;
  options: readonly SelectFieldOption[];
}

export interface SelectFieldProps {
  id: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  options?: readonly SelectFieldOption[];
  groups?: readonly SelectFieldGroup[];
  trailingOptions?: readonly SelectFieldOption[];
}

function supportsCustomizableSelect(): boolean {
  if (typeof document === 'undefined') {
    // Emit customizable-select markup during SSR prerender so supporting browsers parse it natively.
    return true;
  }
  return (
    typeof window !== 'undefined' &&
    'HTMLSelectedContentElement' in window &&
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('appearance', 'base-select')
  );
}

function renderOption(option: SelectFieldOption) {
  return (
    <option key={option.value} value={option.value}>
      <span className="option-text">
        <span className="option-title">{option.label}</span>
        {option.description ? (
          <>
            <span className="visually-hidden">. </span>
            <span className="option-desc">{option.description}</span>
          </>
        ) : null}
      </span>
    </option>
  );
}

export function SelectField({
  id,
  name,
  value,
  onChange,
  disabled = false,
  ariaLabel,
  ariaDescribedBy,
  className,
  options,
  groups,
  trailingOptions,
}: SelectFieldProps) {
  const useSelectedContent = supportsCustomizableSelect();
  const selectClassName = ['select-field', 'select-input', className].filter(Boolean).join(' ');

  return (
    <select
      id={id}
      name={name}
      className={selectClassName}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      onChange={(event) => onChange(event.target.value)}
    >
      {useSelectedContent ? (
        <button type="button">{createElement('selectedcontent')}</button>
      ) : null}
      {options?.map(renderOption)}
      {groups?.map((group) => (
        <optgroup key={group.id} label={group.label}>
          {group.options.map(renderOption)}
        </optgroup>
      ))}
      {trailingOptions?.map(renderOption)}
    </select>
  );
}
