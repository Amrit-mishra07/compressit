import { useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { FileText, Upload } from 'lucide-react';
import { formatBytes } from '../../core/bytes';
import { MAX_PDF_BYTES_DESKTOP, MAX_PDF_BYTES_MOBILE } from '../../pdf/constants';
import { useI18n } from '../../i18n';

export const PDF_DROPZONE_ACCEPT = '.pdf,application/pdf';

export interface PdfDropzoneProps {
  onFile: (file: File) => void;
  isMobile?: boolean;
  maxBytes?: number;
  disabled?: boolean;
  selectedFilename?: string;
  selectedBytes?: number;
}

export function PdfDropzone({
  onFile,
  isMobile = false,
  maxBytes,
  disabled = false,
  selectedFilename,
  selectedBytes,
}: PdfDropzoneProps) {
  const { dict, formatTemplate } = useI18n();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const resolvedMaxBytes =
    maxBytes ?? (isMobile ? MAX_PDF_BYTES_MOBILE : MAX_PDF_BYTES_DESKTOP);
  const modeLabel = isMobile ? dict.pdf.dropzone.modeMobile : dict.pdf.dropzone.modeDesktop;

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      onFile(file);
    }
    event.target.value = '';
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (disabled) return;
    const file = event.dataTransfer.files[0];
    if (file) {
      onFile(file);
    }
  };

  const className = [
    'pdf-dropzone',
    isDragging && !disabled ? 'pdf-dropzone--active' : '',
    disabled ? 'pdf-dropzone--disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={className}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="dropzone-heading">
        <FileText className="dropzone-icon" aria-hidden="true" />
        <p className="dropzone-title">
          {isDragging ? dict.pdf.dropzone.activeTitle : dict.pdf.dropzone.title}
        </p>
      </div>

      <input
        ref={inputRef}
        id={inputId}
        className="visually-hidden"
        type="file"
        accept={PDF_DROPZONE_ACCEPT}
        disabled={disabled}
        onChange={handleInputChange}
        aria-label={dict.pdf.dropzone.inputLabel}
      />

      <div className="dropzone-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={18} aria-hidden="true" />
          <span>
            {selectedFilename
              ? dict.pdf.dropzone.replaceFileButton
              : dict.pdf.dropzone.pickFileButton}
          </span>
        </button>
      </div>

      {selectedFilename && (
        <p className="pdf-dropzone-selected tabular-nums">
          {formatTemplate(dict.pdf.dropzone.selectedLabel, {
            name: selectedFilename,
            size: typeof selectedBytes === 'number' ? formatBytes(selectedBytes) : '',
          }).replace(' ()', '')}
        </p>
      )}

      <div className="dropzone-notes">
        <p>{dict.pdf.dropzone.formatsHint}</p>
        <p className="tabular-nums">
          {formatTemplate(dict.pdf.dropzone.sizeCapLabel, {
            max: formatBytes(resolvedMaxBytes),
            mode: modeLabel,
          })}
        </p>
        {disabled && <p>{dict.pdf.dropzone.disabledHint}</p>}
      </div>
    </div>
  );
}
