type Titles = readonly [string, string, string, string, string, string, string]
const english: Titles = ['Original form: ', 'Meanings', 'Examples', 'Etymology', 'Meaning in context', 'Sentence meaning', 'Idioms and collocations']

// Content language follows the result target. Region variants share their base language.
const titles: Readonly<Record<string, Titles>> = {
    en: english,
    'zh-hans': ['原形：', '释义', '例句', '词源', '语境释义', '句意', '习语与搭配'],
    'zh-hant': ['原形：', '釋義', '例句', '詞源', '語境釋義', '句意', '習語與搭配'],
    yue: ['原形：', '釋義', '例句', '詞源', '語境釋義', '句意', '慣用語同搭配'],
    lzh: ['原形：', '釋義', '例句', '詞源', '境中義', '句義', '成語與詞組'],
    ja: ['原形：', '意味', '例文', '語源', '文脈での意味', '文の意味', '慣用句と連語'],
    ko: ['원형: ', '뜻', '예문', '어원', '문맥에서의 뜻', '문장의 뜻', '관용구와 연어'],
    fr: ['Forme originale : ', 'Définitions', 'Exemples', 'Étymologie', 'Sens en contexte', 'Sens de la phrase', 'Expressions et collocations'],
    de: ['Grundform: ', 'Bedeutungen', 'Beispiele', 'Etymologie', 'Bedeutung im Kontext', 'Satzbedeutung', 'Redewendungen und Wortverbindungen'],
    es: ['Forma original: ', 'Significados', 'Ejemplos', 'Etimología', 'Significado en contexto', 'Significado de la oración', 'Modismos y colocaciones'],
    it: ['Forma originale: ', 'Significati', 'Esempi', 'Etimologia', 'Significato nel contesto', 'Significato della frase', 'Modi di dire e collocazioni'],
    ru: ['Начальная форма: ', 'Значения', 'Примеры', 'Этимология', 'Значение в контексте', 'Смысл предложения', 'Идиомы и словосочетания'],
    pt: ['Forma original: ', 'Significados', 'Exemplos', 'Etimologia', 'Significado no contexto', 'Significado da frase', 'Expressões idiomáticas e colocações'],
    nl: ['Grondvorm: ', 'Betekenissen', 'Voorbeelden', 'Etymologie', 'Betekenis in de context', 'Betekenis van de zin', 'Uitdrukkingen en woordcombinaties'],
    pl: ['Forma podstawowa: ', 'Znaczenia', 'Przykłady', 'Etymologia', 'Znaczenie w kontekście', 'Znaczenie zdania', 'Idiomy i kolokacje'],
    ar: ['الصيغة الأصلية: ', 'المعاني', 'أمثلة', 'أصل الكلمة', 'المعنى في السياق', 'معنى الجملة', 'التعابير الاصطلاحية والتراكيب'],
    tr: ['Temel biçim: ', 'Anlamlar', 'Örnekler', 'Köken', 'Bağlamdaki anlam', 'Cümlenin anlamı', 'Deyimler ve eşdizimler'],
    uk: ['Початкова форма: ', 'Значення', 'Приклади', 'Етимологія', 'Значення в контексті', 'Зміст речення', 'Ідіоми та словосполучення'],
    vi: ['Dạng gốc: ', 'Nghĩa', 'Ví dụ', 'Từ nguyên', 'Nghĩa trong ngữ cảnh', 'Nghĩa của câu', 'Thành ngữ và kết hợp từ'],
    th: ['รูปคำเดิม: ', 'ความหมาย', 'ตัวอย่าง', 'ที่มาของคำ', 'ความหมายในบริบท', 'ความหมายของประโยค', 'สำนวนและคำที่ใช้ร่วมกัน'],
    id: ['Bentuk dasar: ', 'Arti', 'Contoh', 'Etimologi', 'Arti dalam konteks', 'Arti kalimat', 'Idiom dan kolokasi'],
    ms: ['Bentuk asal: ', 'Makna', 'Contoh', 'Etimologi', 'Makna dalam konteks', 'Makna ayat', 'Simpulan bahasa dan kolokasi'],
    hi: ['मूल रूप: ', 'अर्थ', 'उदाहरण', 'व्युत्पत्ति', 'संदर्भ में अर्थ', 'वाक्य का अर्थ', 'मुहावरे और शब्द संयोजन'],
    bn: ['মূল রূপ: ', 'অর্থ', 'উদাহরণ', 'শব্দের উৎপত্তি', 'প্রসঙ্গে অর্থ', 'বাক্যের অর্থ', 'বাগধারা ও শব্দের সংযোগ'],
    fa: ['صورت اصلی: ', 'معانی', 'مثال‌ها', 'ریشه‌شناسی', 'معنی در بافت', 'معنی جمله', 'اصطلاحات و هم‌آیندها'],
    he: ['צורת יסוד: ', 'משמעויות', 'דוגמאות', 'אטימולוגיה', 'משמעות בהקשר', 'משמעות המשפט', 'ניבים וצירופי מילים'],
    el: ['Αρχική μορφή: ', 'Σημασίες', 'Παραδείγματα', 'Ετυμολογία', 'Σημασία στο πλαίσιο', 'Νόημα της πρότασης', 'Ιδιωματισμοί και συνάψεις'],
    cs: ['Základní tvar: ', 'Významy', 'Příklady', 'Etymologie', 'Význam v kontextu', 'Význam věty', 'Idiomy a kolokace'],
    sv: ['Grundform: ', 'Betydelser', 'Exempel', 'Etymologi', 'Betydelse i sammanhanget', 'Meningens betydelse', 'Idiom och kollokationer'],
    da: ['Grundform: ', 'Betydninger', 'Eksempler', 'Etymologi', 'Betydning i konteksten', 'Sætningens betydning', 'Idiomer og kollokationer'],
    fi: ['Perusmuoto: ', 'Merkitykset', 'Esimerkit', 'Etymologia', 'Merkitys asiayhteydessä', 'Lauseen merkitys', 'Idiomit ja kollokaatiot'],
    no: ['Grunnform: ', 'Betydninger', 'Eksempler', 'Etymologi', 'Betydning i sammenhengen', 'Setningens betydning', 'Idiomer og kollokasjoner'],
    hu: ['Alapalak: ', 'Jelentések', 'Példák', 'Etimológia', 'Jelentés a szövegkörnyezetben', 'A mondat jelentése', 'Idiómák és szókapcsolatok'],
    ro: ['Forma de bază: ', 'Sensuri', 'Exemple', 'Etimologie', 'Sens în context', 'Sensul propoziției', 'Expresii idiomatice și colocații'],
    bg: ['Основна форма: ', 'Значения', 'Примери', 'Етимология', 'Значение в контекста', 'Смисъл на изречението', 'Идиоми и словосъчетания'],
    hr: ['Osnovni oblik: ', 'Značenja', 'Primjeri', 'Etimologija', 'Značenje u kontekstu', 'Značenje rečenice', 'Idiomi i kolokacije'],
    sk: ['Základný tvar: ', 'Významy', 'Príklady', 'Etymológia', 'Význam v kontexte', 'Význam vety', 'Idiómy a kolokácie'],
    sl: ['Osnovna oblika: ', 'Pomeni', 'Primeri', 'Etimologija', 'Pomen v kontekstu', 'Pomen stavka', 'Idiomi in kolokacije'],
    sr: ['Основни облик: ', 'Значења', 'Примери', 'Етимологија', 'Значење у контексту', 'Значење реченице', 'Идиоми и колокације'],
    lt: ['Pradinė forma: ', 'Reikšmės', 'Pavyzdžiai', 'Etimologija', 'Reikšmė kontekste', 'Sakinio reikšmė', 'Idiomos ir kolokacijos'],
    lv: ['Pamatforma: ', 'Nozīmes', 'Piemēri', 'Etimoloģija', 'Nozīme kontekstā', 'Teikuma nozīme', 'Idiomas un kolokācijas'],
    et: ['Algvorm: ', 'Tähendused', 'Näited', 'Etümoloogia', 'Tähendus kontekstis', 'Lause tähendus', 'Idioomid ja kollokatsioonid'],
    ca: ['Forma original: ', 'Significats', 'Exemples', 'Etimologia', 'Significat en context', 'Significat de la frase', 'Modismes i col·locacions'],
    eu: ['Jatorrizko forma: ', 'Esanahiak', 'Adibideak', 'Etimologia', 'Testuinguruko esanahia', 'Esaldiaren esanahia', 'Esamoldeak eta kolokazioak'],
    gl: ['Forma orixinal: ', 'Significados', 'Exemplos', 'Etimoloxía', 'Significado no contexto', 'Significado da oración', 'Modismos e colocacións'],
    af: ['Grondvorm: ', 'Betekenisse', 'Voorbeelde', 'Etimologie', 'Betekenis in konteks', 'Sinbetekenis', 'Idiome en kollokasies'],
    sw: ['Umbo la msingi: ', 'Maana', 'Mifano', 'Asili ya neno', 'Maana katika muktadha', 'Maana ya sentensi', 'Nahau na miunganiko ya maneno'],
    ur: ['اصل صورت: ', 'معانی', 'مثالیں', 'اشتقاق', 'سیاق میں معنی', 'جملے کا مطلب', 'محاورے اور لفظی تراکیب'],
    ta: ['மூல வடிவம்: ', 'பொருள்கள்', 'எடுத்துக்காட்டுகள்', 'சொற்பிறப்பியல்', 'சூழலில் பொருள்', 'வாக்கியத்தின் பொருள்', 'மரபுத்தொடர்களும் சொற்சேர்க்கைகளும்'],
    te: ['మూల రూపం: ', 'అర్థాలు', 'ఉదాహరణలు', 'పదవ్యుత్పత్తి', 'సందర్భంలో అర్థం', 'వాక్యం అర్థం', 'జాతీయాలు మరియు పదబంధాలు'],
    mn: ['Үндсэн хэлбэр: ', 'Утга', 'Жишээ', 'Үгийн гарал', 'Хам сэдэв дэх утга', 'Өгүүлбэрийн утга', 'Хэлц ба үгийн холбоо'],
    kk: ['Бастапқы тұлға: ', 'Мағыналар', 'Мысалдар', 'Сөз төркіні', 'Мәнмәтіндегі мағына', 'Сөйлемнің мағынасы', 'Тұрақты тіркестер мен сөз тіркестері'],
    ug: ['ئەسلى شەكىل: ', 'مەنىلەر', 'مىساللار', 'سۆزنىڭ كېلىپ چىقىشى', 'كونتېكىستتىكى مەنىسى', 'جۈملىنىڭ مەنىسى', 'ئىبارىلەر ۋە سۆز بىرىكمىلىرى'],
    tl: ['Orihinal na anyo: ', 'Mga kahulugan', 'Mga halimbawa', 'Etimolohiya', 'Kahulugan sa konteksto', 'Kahulugan ng pangungusap', 'Mga idyoma at kolokasyon'],
    la: ['Forma originalis: ', 'Significationes', 'Exempla', 'Etymologia', 'Significatio in contextu', 'Sensus sententiae', 'Locutiones et collocationes'],
    eo: ['Baza formo: ', 'Signifoj', 'Ekzemploj', 'Etimologio', 'Signifo en kunteksto', 'Signifo de la frazo', 'Idiomoj kaj vortkombinoj'],
}

export function dictionaryContentTitles(targetLanguage: string | undefined) {
    const code = targetLanguage?.replaceAll('_', '-').toLowerCase() ?? ''
    const base = code.split('-')[0] ?? ''
    const key = base === 'zh' ? /^(?:zh-hant(?:-|$)|zh-(?:tw|hk|mo)(?:-|$))/.test(code) ? 'zh-hant' : 'zh-hans' : base
    const [originalForm, meanings, examples, etymology, meaningInContext, sentenceMeaning, idioms] = titles[key] ?? english
    return { originalForm, meanings, examples, etymology, meaningInContext, sentenceMeaning, idioms }
}
