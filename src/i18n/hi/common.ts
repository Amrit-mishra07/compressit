import type { TranslationDict } from '../en';

export const hiCommon: Pick<
  TranslationDict,
  | 'brand'
  | 'nav'
  | 'hero'
  | 'qualityBand'
  | 'langSwitcher'
  | 'pwa'
  | 'inAppBrowser'
  | 'leaveWarning'
  | 'shareTarget'
  | 'notFound'
> = {
  brand: {
    name: 'compressit',
    tagline: 'आपके डिवाइस पर ही कंप्रेस होता है। कुछ भी अपलोड नहीं होता।',
  },
  nav: {
    skipToContent: 'मुख्य सामग्री पर जाएं',
    primaryLabel: 'मुख्य नेविगेशन',
    image: 'इमेज',
    pdf: 'PDF',
    themeLabel: 'रंग थीम',
    themeSystem: 'थीम: सिस्टम',
    themeLight: 'थीम: लाइट',
    themeDark: 'थीम: डार्क',
    themeCycleHint: 'सिस्टम, लाइट और डार्क थीम के बीच बदलें।',
  },
  hero: {
    headline: 'अपनी फ़ाइल को लिमिट के अंदर लाएं',
    subhead: 'आपके डिवाइस पर ही कंप्रेस होता है। कुछ भी अपलोड नहीं होता।',
    pageTitleImage: 'compressit — इमेज कंप्रेसर',
    pageTitlePdf: 'compressit — PDF टूल्स',
  },
  qualityBand: {
    lossless: 'लॉसलेस',
    'looks-identical': 'लगभग एक जैसा',
    'very-close': 'काफ़ी करीब',
    'visibly-softer': 'थोड़ा हल्का',
    'heavily-compressed': 'ज़्यादा कंप्रेस्ड',
  },
  langSwitcher: {
    label: 'भाषा',
    en: 'EN',
    hi: 'हिन्दी',
    switchToHi: 'भाषा हिन्दी में बदलें',
    switchToEn: 'भाषा English में बदलें',
  },
  pwa: {
    updateTitle: 'नया वर्ज़न तैयार है',
    updateBody: 'नए सुधार पाने के लिए पेज रीलोड करें। आपकी फ़ाइलें आपके डिवाइस पर ही रहेंगी।',
    updateAction: 'अभी रीलोड करें',
    updateLater: 'बाद में',
    updateDeferredWhileBusy: 'नया वर्ज़न तैयार है और मौजूदा काम पूरा होते ही दिखाई देगा।',
    installTitle: 'compressit इंस्टॉल करें',
    installBody: 'ऑफ़लाइन और तेज़ इस्तेमाल के लिए इसे होम स्क्रीन पर जोड़ें। कोई विज्ञापन या ट्रैकिंग नहीं।',
    installAction: 'इंस्टॉल करें',
    installDismiss: 'अभी नहीं',
  },
  inAppBrowser: {
    title: 'Chrome या Safari में खोलें',
    body: 'यह इन-ऐप ब्राउज़र डाउनलोड, कैमरा एक्सेस या फ़ाइल सेव करने में रुकावट डाल सकता है। बेहतर नतीजे के लिए यह पेज अपने मुख्य ब्राउज़र में खोलें।',
    copyLink: 'लिंक कॉपी करें',
    copied: 'लिंक कॉपी हो गया',
    dismiss: 'बंद करें',
  },
  leaveWarning: {
    message: 'आपके डिवाइस पर अभी एक फ़ाइल प्रोसेस हो रही है। इस पेज से हटने पर वह रद्द हो जाएगी।',
  },
  shareTarget: {
    hint: 'सुझाव: Android पर इंस्टॉल करने के बाद आप गैलरी या Files ऐप से फ़ोटो या PDF सीधे compressit में शेयर कर सकते हैं।',
    receivedImages: 'आपके डिवाइस पर शेयर की गई {count} इमेज लोड हो गईं।',
    receivedPdf: 'आपके डिवाइस पर शेयर की गई PDF लोड हो गई।',
    emptyOrWrongType: 'उस शेयर में कोई समर्थित इमेज या PDF फ़ाइल नहीं मिली।',
  },
  notFound: {
    title: 'पेज नहीं मिला — compressit',
    heading: 'पेज नहीं मिला',
    body: 'यह पेज मौजूद नहीं है। फ़ाइल कंप्रेस करने के लिए वापस जाएं।',
    backButton: 'कंप्रेसर पर वापस जाएं',
  },
};
