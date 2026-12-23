import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Camera, ClipboardPaste, Upload } from 'lucide-react';
import { useI18n } from '../i18n';

export const DROPZONE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,.pdf';

export interface DropzoneProps {
  onFiles: (files: File[]) => void;
  maxBatchCount?: number;
  isMobile?: boolean;
  disabled?: boolean;
  listenPaste?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'file' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
  }
  return target.isContentEditable;
}

export function Dropzone({
  onFiles,
  maxBatchCount,
  isMobile = false,
  disabled = false,
  listenPaste = true,
}: DropzoneProps) {
  const { dict, formatTemplate } = useI18n();
  const fileInputId = useId();
  const cameraInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const resolvedMaxBatch = maxBatchCount ?? (isMobile ? 15 : 30);

  useEffect(() => {
    if (!listenPaste || disabled) return;
    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        event.preventDefault();
        onFiles(files);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [disabled, listenPaste, onFiles]);

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const list = event.target.files;
    if (list && list.length > 0) {
      onFiles(Array.from(list));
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
    const list = event.dataTransfer.files;
    if (list && list.length > 0) {
      onFiles(Array.from(list));
    }
  };

  const className = [
    'dropzone',
    isDragging && !disabled ? 'dropzone--active' : '',
    disabled ? 'dropzone--disabled' : '',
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
        <Upload className="dropzone-icon" aria-hidden="true" />
        <p className="dropzone-title">
          {isDragging ? dict.dropzone.activeTitle : dict.dropzone.title}
        </p>
      </div>

      <input
        ref={fileInputRef}
        id={fileInputId}
        className="visually-hidden"
        type="file"
        multiple
        accept={DROPZONE_ACCEPT}
        disabled={disabled}
        onChange={handleInputChange}
        aria-label={dict.dropzone.inputLabel}
      />

      <input
        ref={cameraInputRef}
        id={cameraInputId}
        className="visually-hidden"
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled}
        onChange={handleInputChange}
        aria-label={dict.dropzone.cameraInputLabel}
      />

      <div className="dropzone-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={18} aria-hidden="true" />
          <span>{dict.dropzone.pickFilesButton}</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary"
          disabled={disabled}
          onClick={() => cameraInputRef.current?.click()}
        >
          <Camera size={18} aria-hidden="true" />
          <span>{dict.dropzone.cameraButton}</span>
        </button>
      </div>

      <div className="dropzone-notes">
        <p>{dict.dropzone.formatsHint}</p>
        <p className="dropzone-paste-line">
          <ClipboardPaste size={16} aria-hidden="true" />
          <span>{dict.dropzone.pasteHint}</span>
        </p>
        <p className="tabular-nums">
          {formatTemplate(dict.dropzone.batchLimit, {
            max: resolvedMaxBatch,
            mode: isMobile ? dict.dropzone.batchModeMobile : dict.dropzone.batchModeDesktop,
          })}
        </p>
        {disabled && <p>{dict.dropzone.disabledHint}</p>}
      </div>
    </div>
  );
}
