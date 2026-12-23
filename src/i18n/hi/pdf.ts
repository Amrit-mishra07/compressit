import type { TranslationDict } from '../en';

export const hiPdf: Pick<TranslationDict, 'pdf'> = {
  pdf: {
    pageTitle: 'अपनी PDF को लिमिट के अंदर कंप्रेस करें',
    badge: 'ऑन-डिवाइस PDF',
    body: 'आपके डिवाइस पर ही जांच और कंप्रेशन होता है। कुछ भी अपलोड नहीं होता।',
    checkTitle: 'अभी एक PDF जांचें',
    checkBody:
      'आप इमेज पेज पर भी PDF जोड़कर जांच सकते हैं कि वह पोर्टल पर अपलोड करने से पहले लॉक या एन्क्रिप्टेड है या नहीं।',
    openImageAction: 'इमेज टूल्स खोलें',
    statusNote: 'आपके डिवाइस पर ही जांच और कंप्रेशन होता है। कुछ भी अपलोड नहीं होता।',
    engines: {
      'lossless-cleanup': 'लॉसलेस क्लीनअप',
      'surgical-images': 'केवल इमेज कंप्रेशन',
      ghostscript: 'पूरा PDF इंजन (Ghostscript)',
      'mrc-scan': 'स्कैन दस्तावेज़ ऑप्टिमाइज़र (MRC)',
      'rasterize-smallest': 'सबसे छोटा मोड (रास्टराइज़्ड पेज)',
      original: 'असली फ़ाइल रखी गई',
    },
    dropzone: {
      title: 'PDF यहाँ छोड़ें या फ़ाइल चुनें',
      activeTitle: 'यह PDF जोड़ने के लिए छोड़ दें',
      formatsHint: 'एक बार में एक PDF (.pdf) फ़ाइल चलती है। पूरा काम आपके डिवाइस पर होता है।',
      pickFileButton: 'PDF चुनें',
      replaceFileButton: 'दूसरी PDF चुनें',
      inputLabel: 'जांचने और कंप्रेस करने के लिए PDF फ़ाइल चुनें',
      sizeCapLabel: 'फ़ाइल लिमिट: {mode} पर अधिकतम {max}।',
      modeMobile: 'मोबाइल',
      modeDesktop: 'डेस्कटॉप',
      selectedLabel: 'चुनी हुई: {name} ({size})',
      disabledHint: 'मौजूदा PDF काम पूरा होने का इंतज़ार किया जा रहा है।',
    },
    target: {
      heading: 'लक्ष्य फ़ाइल साइज़',
      presetsLabel: 'जल्दी PDF लिमिट चुनें',
      customButton: 'कस्टम',
      noLimitButton: 'कोई लिमिट नहीं',
      noLimitNote: 'कोई तय लिमिट नहीं चुनी गई है। compressit चुनी गई क्वालिटी के साथ हल्का ऑप्टिमाइज़ करेगा।',
      rangeToggle: 'न्यूनतम–अधिकतम रेंज चुनें',
      minKbLabel: 'न्यूनतम साइज़ (KB)',
      maxKbLabel: 'अधिकतम साइज़ (KB)',
      maxMbLabel: 'अधिकतम साइज़ (MB)',
      safetyCeiling: 'सुरक्षित अधिकतम सीमा: {maxBytes} bytes (1 KB = 1,000 B दशमलव लिमिट)।',
      safetyWindow:
        'सुरक्षित रेंज: {minBytes}–{maxBytes} bytes (न्यूनतम 1,024 B/KB और अधिकतम 1,000 B/KB इस्तेमाल करता है)।',
      conflictWarning:
        'बाइनरी और दशमलव KB लिमिट लागू होने के बाद न्यूनतम ({minBytes} bytes) अधिकतम ({maxBytes} bytes) से बड़ा हो जाता है। न्यूनतम कम करें या अधिकतम बढ़ाएं।',
      activeSummaryMax: 'लक्ष्य: {max} से कम',
      activeSummaryRange: 'लक्ष्य: {min}–{max}',
      activeSummaryNone: 'लक्ष्य: हल्का कंप्रेशन (कोई तय लिमिट नहीं)',
    },
    analysis: {
      heading: 'इस PDF के अंदर क्या है',
      versionLabel: 'PDF {version}',
      pagesLabel: 'पेज',
      pageCountSingle: '1 पेज',
      pageCountPlural: '{count} पेज',
      giantPagesNote: '24 इंच से बड़े {count} पेज',
      docClassLabel: 'दस्तावेज़ का प्रकार',
      docClassScan: 'स्कैन किए गए पेज',
      docClassMixed: 'मिश्रित (स्कैन और टेक्स्ट)',
      docClassDigital: 'डिजिटल टेक्स्ट और ग्राफ़िक्स',
      docClassEmpty: 'पढ़ने योग्य पेज सामग्री नहीं मिली',
      textLabel: 'टेक्स्ट लेयर',
      textPresent: '{pages} पेज पर चुनने योग्य टेक्स्ट ({chars} अक्षर)',
      textInvisibleOcr: 'अदृश्य OCR टेक्स्ट लेयर मौजूद है',
      textDevanagari: 'देवनागरी लिपि पाई गई',
      textAbsent: 'चुनने योग्य टेक्स्ट लेयर नहीं है',
      formsLabel: 'फ़ॉर्म',
      formsNone: 'कोई भरने वाला फ़ॉर्म नहीं',
      formsAcroform: 'भरने वाला AcroForm ({count} फ़ील्ड)',
      formsXfa: 'XFA फ़ॉर्म ({count} फ़ील्ड)',
      formsBoth: 'AcroForm और XFA ({count} फ़ील्ड)',
      formsSignatureFields: 'हस्ताक्षर फ़ील्ड मौजूद हैं',
      signaturesLabel: 'डिजिटल हस्ताक्षर',
      signaturesNone: 'कोई डिजिटल हस्ताक्षर नहीं',
      signaturesPresent: '{count} डिजिटल हस्ताक्षर मिले',
      attachmentsLabel: 'अटैचमेंट',
      attachmentsNone: 'कोई एम्बेडेड फ़ाइल नहीं',
      attachmentsPresent: '{count} एम्बेडेड फ़ाइलें',
      attachmentsPortfolio: '{count} एम्बेडेड फ़ाइलों वाला PDF पोर्टफ़ोलियो',
      encryptionLabel: 'सुरक्षा',
      encryptionNone: 'पासवर्ड से लॉक नहीं',
      encryptionOpenPassword: 'खोलने के लिए पासवर्ड ज़रूरी',
      encryptionRestrictionsOnly: 'केवल एडिटिंग रोक (फ़ाइल खराब नहीं है)',
      encryptionUnknown: 'अज्ञात सुरक्षा संकेत',
      xrefRecoveredTitle: 'क्षतिग्रस्त फ़ाइल इंडेक्स ठीक किया गया',
      xrefRecoveredBody:
        'PDF की xref इंडेक्स तालिका खराब थी और compressit ने जांच के लिए इसे आपके डिवाइस पर दोबारा बनाया है। जमा करने से पहले पेज संख्या और प्रीव्यू ध्यान से देख लें।',
      floorTitle: 'कम न होने वाले हिस्से पहले ही लक्ष्य से बड़े हैं',
      floorBody:
        'फ़ॉन्ट, वेक्टर, सुरक्षित रखी गई इमेज या अटैचमेंट मिलाकर लगभग {floor} हैं, जो आपकी {target} लिमिट से {gap} ज़्यादा है। मुख्य हिस्से: {factors}।',
      floorBodyNoTarget:
        'कम न होने वाले हिस्से (फ़ॉन्ट, वेक्टर, सुरक्षित इमेज या अटैचमेंट) मिलाकर लगभग {floor} हैं।',
      floorAttachmentsHint: 'अटैचमेंट हटाने की अनुमति देने से यह न्यूनतम साइज़ {size} कम हो जाएगा।',
      floorFactors: {
        fonts: 'एम्बेडेड फ़ॉन्ट',
        'vectors-or-other': 'टेक्स्ट, वेक्टर और पेज संरचना',
        attachments: 'एम्बेडेड अटैचमेंट',
        'passthrough-images': 'बिना बदलाव रखी इमेज (CMYK, JPX, JBIG2 या मास्क)',
      },
      breakdownHeading: 'साइज़ का बंटवारा ({total})',
      breakdownAria: 'PDF साइज़ का बंटवारा: {summary}',
      segCompressibleImages: 'इमेज (कंप्रेस योग्य)',
      segPassthroughImages: 'इमेज (बिना बदलाव)',
      segFonts: 'फ़ॉन्ट',
      segAttachments: 'अटैचमेंट',
      segOther: 'अन्य (टेक्स्ट, वेक्टर, संरचना)',
      imageStatsNote: 'कुल {total} इमेज · {unique} अलग · {shared} दोबारा इस्तेमाल · {smask} ट्रांसपैरेंसी मास्क जोड़े',
      valueWithPercent: '{size} ({percent}%)',
    },
    guards: {
      heading: 'सुरक्षा जांच और अनुमतियाँ',
      openPasswordTitle: 'इस PDF को खोलने के लिए पासवर्ड दर्ज करें',
      openPasswordBody:
        'इस PDF को खोलने के लिए पासवर्ड चाहिए। यह केवल आपके डिवाइस पर उपयोग होता है, कहीं सेव या भेजा नहीं जाता। कंप्रेस्ड आउटपुट अनलॉक रहेगा।',
      openPasswordLabel: 'PDF ओपन पासवर्ड',
      openPasswordPlaceholder: 'पासवर्ड दर्ज करें',
      unlockButton: 'डिवाइस पर अनलॉक करें',
      unlockingButton: 'अनलॉक हो रहा है',
      unlockedOutputNote: 'कंप्रेस्ड आउटपुट अनलॉक होगा ताकि अपलोड पोर्टल इसे आसानी से खोल सकें।',
      wrongPasswordError: 'उस पासवर्ड से PDF नहीं खुली। स्पेलिंग और बड़े-छोटे अक्षर जांचकर दोबारा कोशिश करें।',
      restrictionsTitle: 'केवल अनुमति रोक — यह PDF खराब नहीं है',
      restrictionsBody:
        'यह PDF बिना पासवर्ड के खुलती है, लेकिन बनाने वाले ने इसमें प्रिंट/एडिट की रोक लगाई है। यह खराब नहीं है। चाहें तो हटाने के लिए ओनर पासवर्ड डाल सकते हैं।',
      ownerPasswordLabel: 'ओनर पासवर्ड (वैकल्पिक)',
      permPrint: 'प्रिंटिंग',
      permCopy: 'टेक्स्ट कॉपी',
      permModify: 'एडिटिंग',
      permAnnotate: 'एनोटेशन',
      permAllowed: 'अनुमति है',
      permRestricted: 'रोक लगी है',
      signedTitle: 'यह PDF डिजिटल रूप से हस्ताक्षरित है',
      signedBody:
        'हस्ताक्षरित PDF में कोई भी बदलाव उसका क्रिप्टोग्राफ़िक हस्ताक्षर तोड़ देता है। अगर पोर्टल हस्ताक्षर जांचता है, तो इसे कंप्रेस करने के बजाय जारी करने वाले से छोटी कॉपी मांगें।',
      confirmBreakSignatures: 'मैं समझता हूँ कि कंप्रेस करने से इस कॉपी में डिजिटल हस्ताक्षर टूट जाएंगे',
      formsTitle: 'इस PDF में भरने वाले फ़ॉर्म हैं',
      formsBody:
        'फ़ॉर्म कभी भी चुपचाप फ़्लैट नहीं किए जाते। इंटरैक्टिव फ़ील्ड बचाने के लिए इसे अनचेक रखें, या केवल तभी अनुमति दें जब पोर्टल स्टैटिक कॉपी स्वीकार करता हो।',
      xfaExtraBody:
        'XFA डायनामिक फ़ॉर्म विशेष रूप से संवेदनशील होते हैं और दोबारा लिखने पर उनका लेआउट बदल सकता है।',
      allowFlattenForms: 'ज़रूरत होने पर भरने वाले या XFA फ़ॉर्म फ़्लैट करने की अनुमति दें',
      attachmentsTitle: 'इस PDF में एम्बेडेड अटैचमेंट हैं',
      attachmentsBody:
        'एम्बेडेड फ़ाइलें ({count}) कभी चुपचाप नहीं हटाई जातीं। यह बॉक्स तभी चुनें जब आपको कंप्रेस्ड कॉपी में वे अटैचमेंट न चाहिए हों।',
      attachmentsPortfolioExtra: 'यह फ़ाइल कई दस्तावेज़ों वाला PDF पोर्टफ़ोलियो है।',
      allowDropAttachments: 'जगह बचाने के लिए एम्बेडेड अटैचमेंट हटाने की अनुमति दें',
      gsLabel: 'ज़रूरत होने पर एक बार PDF इंजन डाउनलोड करने की अनुमति दें (~15 MB)',
      gsHint:
        'यह तभी डाउनलोड होगा जब तेज़ इन-बिल्ट इंजन आपकी लिमिट तक न पहुँच पाएं। दोबारा उपयोग के लिए ब्राउज़र कैश में सेव रहता है।',
      compressButton: 'PDF कंप्रेस करें',
      compressHintProtected:
        'अनचेक सुरक्षा विकल्प जहाँ तक हो सके सुरक्षित रहते हैं; उन्हें बदलने वाले इंजन छोड़ दिए जाएंगे।',
      compressHintSigned: 'कंप्रेस करने से पहले ऊपर डिजिटल हस्ताक्षर की पुष्टि वाला बॉक्स चुनें।',
      compressHintLocked: 'कंप्रेस करने से पहले ऊपर PDF अनलॉक करें।',
    },
    progress: {
      heading: 'आपके डिवाइस पर काम चल रहा है',
      stageAnalyzing: 'PDF संरचना की जांच हो रही है',
      stageOptimising: 'PDF ऑप्टिमाइज़ हो रही है',
      stageGsDownload: 'PDF इंजन लाया जा रहा है (एक बार)',
      stageVerifying: 'सही परिणाम के लिए हर पेज की जांच हो रही है',
      stagePackaging: 'PDF तैयार की जा रही है',
      phasePreparing: 'तैयारी',
      phaseRunning: 'प्रोसेसिंग',
      phaseEncoding: 'PDF लिखी जा रही है',
      engineLabel: 'चालू इंजन: {engine}',
      pageProgress: 'पेज {page} / {total}',
      downloadTitle: 'PDF इंजन लाया जा रहा है (एक बार)',
      downloadCached: 'डिवाइस कैश से लोड हुआ',
      downloadProgress: '{loaded} / {total}',
      downloadStarting: 'डाउनलोड की तैयारी',
      bestSoFar: 'अब तक का सबसे छोटा जांचा हुआ साइज़: {size}',
      cancelButton: 'रद्द करें',
      cancellingButton: 'रद्द हो रहा है',
    },
    result: {
      heading: 'कंप्रेशन का नतीजा',
      sizeBeforeAfter: '{before} से {after}',
      savedPercent: '{percent}% छोटी',
      grewPercent: '{percent}% बड़ी',
      sameSize: 'उतना ही साइज़',
      engineLabel: 'इस्तेमाल किया गया इंजन: {engine}',
      qualityLabel: 'दिखने वाली क्वालिटी: {band}',
      qualityUnavailable: 'इस ब्राउज़र में पेज-दर-पेज क्वालिटी स्कोर उपलब्ध नहीं है।',
      targetMissedTitle: 'अभी भी लिमिट से {gap} ज़्यादा',
      targetMissedBody:
        'आपकी सुरक्षा सेटिंग्स तोड़े बिना यह सबसे छोटी जांची हुई कॉपी बनी है। थोड़ी बड़ी लिमिट चुनें, PDF को छोटे हिस्सों में बांटें, या अगर टेक्स्ट कॉपी/सर्च करने की ज़रूरत न हो तो नीचे रास्टराइज़्ड मोड आज़माएं।',
      capabilitiesHeading: 'क्या सुरक्षित रहा',
      capTextKept: 'चुनने योग्य टेक्स्ट लेयर सुरक्षित रही',
      capTextLost: 'चुनने योग्य टेक्स्ट लेयर नहीं बची (पेज इमेज में बदले गए)',
      capFormsKept: 'भरने वाले फ़ॉर्म सुरक्षित रहे',
      capFormsFlattened: 'भरने वाले फ़ॉर्म फ़्लैट कर दिए गए',
      capLinksKept: 'लिंक और बुकमार्क सुरक्षित रहे',
      capLinksLost: 'लिंक और बुकमार्क सुरक्षित नहीं रह पाए',
      capUnlocked: 'आउटपुट PDF अनलॉक है (पासवर्ड हटाया गया)',
      capAttachmentsDropped: 'एम्बेडेड अटैचमेंट हटा दिए गए',
      capGsUsed: 'पूरे PDF इंजन (Ghostscript) का उपयोग हुआ',
      capGsCached: 'पूरा PDF इंजन डिवाइस कैश से लोड हुआ',
      capRasterised: 'पेज को इमेज में बदला गया (सबसे छोटा मोड)',
      compareHeading: 'पेज तुलना',
      comparePageLabel: 'तुलना के लिए पेज',
      comparePageOption: 'पेज {page} / {total}',
      compareButton: 'पेज की तुलना करें',
      compareLoading: 'आपके डिवाइस पर पेज प्रीव्यू बन रहा है',
      compareDialogTitle: 'पेज {page} / {total} की तुलना',
      downloadButton: 'PDF डाउनलोड करें',
      shareButton: 'PDF शेयर करें',
      resetButton: 'दूसरी PDF चुनें',
      attemptsSummary: 'इंजनों का प्रदर्शन ({count} कोशिशें)',
      attemptsColEngine: 'इंजन',
      attemptsColSize: 'आउटपुट साइज़',
      attemptsColStatus: 'नतीजा',
      attemptsColNotes: 'कारण / विवरण',
      attemptAccepted: 'चुना गया',
      attemptRejected: 'उपयोग नहीं हुआ',
      attemptSkipped: 'छोड़ा गया',
      attemptNoOutput: 'कोई आउटपुट नहीं',
      attemptStatImages: '{total} में से {replaced} इमेज कंप्रेस हुईं',
      attemptStatDeduped: '{count} डुप्लिकेट इमेज मर्ज हुईं',
      attemptStatDpi: '{dpi} DPI',
      attemptStatMrc: '{count} पेज MRC से ऑप्टिमाइज़ हुए',
      rasteriseHeading: 'सबसे छोटा बनाएं (रास्टराइज़)',
      rasteriseCollapsedSummary: 'और छोटी फ़ाइल चाहिए? (सबसे छोटा रास्टराइज़्ड मोड)',
      rasteriseWarning:
        'यह हर पेज को साधारण इमेज में बदल देता है। टेक्स्ट चुना, खोजा या कॉपी नहीं किया जा सकेगा, भरने वाले फ़ॉर्म फ़्लैट हो जाएंगे और लिंक या बुकमार्क हट जाएंगे।',
      rasteriseConfirm: 'मैं समझता हूँ कि टेक्स्ट चुनने योग्य नहीं रहेगा और फ़ॉर्म फ़्लैट हो जाएंगे',
      rasteriseButton: 'सबसे छोटा बनाएं (रास्टराइज़)',
      extraNotesHeading: 'नोट्स',
    },
    diagnostics: {
      'pdf-exceeds-size-cap':
        'यह PDF इस डिवाइस की सुझाई गई साइज़ सीमा से बड़ी है। इसे बांटकर या डेस्कटॉप ब्राउज़र पर आज़माएं।',
      'pdf-irreducible-floor':
        'कम न होने वाले हिस्से (फ़ॉन्ट, वेक्टर, सुरक्षित इमेज या अटैचमेंट) पहले ही लक्ष्य साइज़ से बड़े हैं।',
      'pdf-kb-window-conflict':
        'बाइनरी (1,024 B) और दशमलव (1,000 B) सुरक्षा सीमा लागू होने के बाद न्यूनतम KB लिमिट अधिकतम KB लिमिट से बड़ी हो जाती है।',
      'pdf-signed-warning':
        'इस PDF में डिजिटल हस्ताक्षर हैं। किसी भी बदलाव से हस्ताक्षर टूट जाएंगे; हस्ताक्षर सुरक्षित रखने हों तो जारी करने वाले से छोटी कॉपी मांगें।',
      'pdf-open-password-required':
        'इस PDF को जांचने या कंप्रेस करने के लिए ओपन पासवर्ड चाहिए। यह केवल आपके डिवाइस पर उपयोग होता है और सेव नहीं होता; आउटपुट अनलॉक रहेगा।',
      'pdf-wrong-password':
        'दर्ज किए गए पासवर्ड से यह PDF नहीं खुली। इसे जांचकर दोबारा कोशिश करें।',
      'pdf-unlocked-output':
        'प्रोसेसिंग के दौरान पासवर्ड लॉक हटा दिया गया, इसलिए आउटपुट PDF अनलॉक है।',
      'pdf-restrictions-only':
        'इस PDF में केवल एडिटिंग या प्रिंटिंग रोक है — यह खराब नहीं है।',
      'pdf-forms-preserved': 'इंटरैक्टिव फ़ॉर्म फ़ील्ड पाए गए।',
      'pdf-forms-flatten-warning':
        'भरने वाले फ़ॉर्म मौजूद हैं। इन्हें कभी चुपचाप फ़्लैट नहीं किया जाता; पहले पुष्टि करें।',
      'pdf-xfa-warning':
        'इस PDF में XFA फ़ॉर्म हैं, जो दोबारा लिखने या फ़्लैट करने पर लेआउट या इंटरैक्टिविटी खो सकते हैं।',
      'pdf-attachments-warning':
        'एम्बेडेड अटैचमेंट या पोर्टफ़ोलियो फ़ाइलें मिलीं। इन्हें कभी चुपचाप नहीं हटाया जाता।',
      'pdf-attachments-dropped':
        'फ़ाइल साइज़ कम करने के लिए अनुमति के अनुसार एम्बेडेड अटैचमेंट हटा दिए गए।',
      'pdf-xref-recovered':
        'क्षतिग्रस्त PDF इंडेक्स तालिका (xref) आपके डिवाइस पर ठीक की गई। अपलोड से पहले पेज ध्यान से देख लें।',
      'pdf-canvas-noise-detected':
        'आपका ब्राउज़र प्राइवेसी सुरक्षा के कारण कैनवास रीडिंग में बदलाव जोड़ रहा है, इसलिए जांच सुरक्षित तुलना मोड पर बदल गई।',
      'pdf-gs-download-failed':
        'वैकल्पिक PDF इंजन डाउनलोड नहीं हो सका, इसलिए compressit ने इन-बिल्ट इंजन इस्तेमाल किए।',
      'pdf-gs-skipped-forms': 'भरने वाले फ़ॉर्म बचाने के लिए पूरा PDF इंजन छोड़ा गया।',
      'pdf-gs-skipped-signatures': 'डिजिटल हस्ताक्षर सुरक्षित रखने के लिए पूरा PDF इंजन छोड़ा गया।',
      'pdf-gs-skipped-attachments': 'एम्बेडेड अटैचमेंट सुरक्षित रखने के लिए पूरा PDF इंजन छोड़ा गया।',
      'pdf-mrc-skipped-photo':
        'यह पेज सामान्य फ़ोटो जैसा लगता है, इसलिए स्कैन दस्तावेज़ ऑप्टिमाइज़र छोड़ा गया।',
      'pdf-rasterize-warning':
        'रास्टराइज़्ड सबसे छोटा मोड हर पेज को इमेज बना देता है: टेक्स्ट चुनने योग्य नहीं रहता और फ़ॉर्म फ़्लैट हो जाते हैं।',
      'pdf-target-missed':
        'आपकी सुरक्षा सेटिंग्स के भीतर रहते हुए यह PDF लक्ष्य साइज़ तक नहीं पहुँच सकी।',
      'pdf-already-fits':
        'यह PDF पहले ही आपके लक्ष्य साइज़ के अंदर है, इसलिए केवल सुरक्षित क्लीनअप पर विचार किया गया।',
      'pdf-kept-original':
        'कोई भी सुरक्षित आउटपुट असली फ़ाइल से छोटा नहीं बना, इसलिए असली PDF ही रखी गई।',
      'pdf-verify-open-failed':
        'जांच के दौरान नई PDF साफ तरीके से दोबारा नहीं खुली, इसलिए इसे अस्वीकार किया गया।',
      'pdf-verify-page-mismatch':
        'पेज संख्या या पेज साइज़ बदल जाने के कारण नई PDF अस्वीकार की गई।',
      'pdf-verify-blank-page':
        'जांच के दौरान एक पेज खाली दिखा, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-black-page':
        'जांच के दौरान एक पेज पूरा काला दिखा, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-inverted-page':
        'एक पेज पर रंग उल्टे दिखे, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-shifted-page':
        'एक पेज पर सामग्री अपनी जगह से खिसक गई, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-text-broken':
        'निकाला गया टेक्स्ट असली से पर्याप्त मेल नहीं खाया, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-devanagari-broken':
        'देवनागरी टेक्स्ट सही रूप में नहीं बचा, इसलिए नई PDF अस्वीकार की गई।',
      'pdf-verify-low-score':
        'दिखने वाली क्वालिटी सुरक्षा स्तर से नीचे गिर गई, इसलिए नई PDF अस्वीकार की गई।',
    },
    errors: {
      'zero-byte': 'यह फ़ाइल खाली है (0 bytes)। असली सामग्री वाली PDF चुनें।',
      'not-pdf': 'यह फ़ाइल सही PDF नहीं लग रही। कोई .pdf दस्तावेज़ चुनकर दोबारा कोशिश करें।',
      'exceeds-input-cap':
        'यह PDF इस डिवाइस की फ़ाइल लिमिट (मोबाइल पर 30 MB, डेस्कटॉप पर 150 MB) से बड़ी है। इसे बांटकर या डेस्कटॉप ब्राउज़र पर आज़माएं।',
      'password-required':
        'यह PDF ओपन पासवर्ड से सुरक्षित है। जांचने और अनलॉक करने के लिए इसे अपने डिवाइस पर दर्ज करें; यह कहीं सेव नहीं होता।',
      'wrong-password':
        'उस पासवर्ड से PDF नहीं खुली। स्पेलिंग और बड़े-छोटे अक्षर जांचकर दोबारा कोशिश करें।',
      'restrictions-only':
        'इस PDF में केवल अनुमति रोक है — यह खराब नहीं है। रोक हटाने के लिए ओनर पासवर्ड डालें।',
      'corrupt-pdf':
        'इंडेक्स रिकवरी की कोशिश के बाद भी यह PDF साफ नहीं पढ़ी जा सकी। अपने व्यूअर से नई कॉपी एक्सपोर्ट करके कोशिश करें।',
      'android-cloud-read':
        'ब्राउज़र इस क्लाउड PDF को नहीं पढ़ सका। इसे अपने डिवाइस पर सेव करके दोबारा चुनें।',
      'out-of-memory':
        'PDF प्रोसेस करते समय डिवाइस की मेमोरी कम पड़ गई। कम पेज में बांटें या डेस्कटॉप ब्राउज़र पर आज़माएं।',
      'wasm-load-failed':
        'ज़रूरी लोकल PDF मॉड्यूल लोड नहीं हो सका। अगर वैकल्पिक इंजन डाउनलोड कर रहे हैं तो कनेक्शन जांचें, या पेज रीफ़्रेश करें।',
      cancelled: 'PDF प्रोसेसिंग रद्द कर दी गई।',
      'internal-error':
        'इस PDF को प्रोसेस करते समय कुछ गड़बड़ हो गई। दोबारा कोशिश करें या दूसरी कॉपी इस्तेमाल करें।',
    },
  },
};
