import type { TranslationDict } from './en';
import { hiCommon } from './hi/common';
import { hiImage } from './hi/image';
import { hiInfo } from './hi/info';
import { hiPdf } from './hi/pdf';

export const hi: TranslationDict = {
  ...hiCommon,
  ...hiImage,
  ...hiPdf,
  ...hiInfo,
};
