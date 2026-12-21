// Kazakh dictionary (kk). EVERY STRING IS AN UNVERIFIED DRAFT: no native speaker has checked it.
// The trailing comment of each line is its confidence (В high / С medium / Н low) and its source:
//   glossary = docs/frontend/kk-glossary.md, site = site/src/locales/kk.ts (itself a machine draft), draft = written for the app.
// docs/frontend/qa/kk-app-pending.md lists all of them; run `node scripts/kk-pending.mjs` to regenerate its table.
// Keys and {parameters} must match ru.ts: tsc checks keys and that each {param} of ru is present; i18n.test.ts checks the rest.
import type { KkDict } from './types';

export const kk: KkDict = {
  // --- common
  'lang.label': 'Тіл', // В site
  'common.back': 'Артқа', // С draft
  'common.cancel': 'Бас тарту', // В glossary
  'common.close': 'Жабу', // Н draft
  'common.retry': 'Қайталау', // В glossary

  // --- formats
  'format.months': 'қаң.|ақп.|нау.|сәу.|мам.|мау.|шіл.|там.|қыр.|қаз.|қар.|жел.', // С draft
  'format.deviceZone': '(құрылғы уақыты)', // С draft
  'ago.none': 'дерек жоқ', // С site
  'ago.now': 'дәл қазір', // С draft
  'ago.min': '{n} мин бұрын', // С draft
  'ago.h': '{n} сағ бұрын', // С draft
  'ago.d': '{n} күн бұрын', // С draft
  'clock.wrong': 'Телефондағы уақыт дұрыс емес — жаңалық мерзімі сервер уақытымен қайта есептелді', // Н draft
  'error.title': 'Бірдеңе дұрыс болмады', // Н draft
  'error.body': 'Қолданба қатеден тоқтады. Аккаунттан шықпадыңыз, деректер жоғалмады.', // Н draft
  'error.restart': 'Қайта іске қосу', // Н draft
  'error.signout': 'Шығу және кэшті тазалау', // Н draft

  // --- errors by server code
  'err.UNAUTHENTICATED': 'Email немесе құпиясөз қате, не болмаса сессия мерзімі өтті', // С draft
  'err.FORBIDDEN_ROLE': 'Бұл әрекет үшін құқық жеткіліксіз', // С draft
  'err.FORBIDDEN_FARM': 'Бұл фермаға қолжетімділік жоқ', // С draft
  'err.NOT_FOUND': 'Табылмады', // В draft
  'err.CONFLICT': 'Деректер өзгерген немесе бір-біріне қайшы келеді. Экранды жаңартып, қайталаңыз.', // Н draft
  'err.conflict.tag': 'Мал қосылмады: мұндай сырға нөмірі бар немесе малдар лимитіне жетті. Сырға нөмірін тексеріп, қайталаңыз.', // Н draft
  'err.conflict.collarCode': 'Бұл кодты қарғыбау бұрыннан тіркелген', // Н draft
  'err.conflict.collarBound': 'Байланыстыру орындалмады: қарғыбау бұрыннан байланған, малда қарғыбау бар немесе олар бір-біріне жарамайды (демо және нақты деректер араласпайды). Экранды жаңартыңыз.', // Н draft
  'err.conflict.email': 'Бұл email-мен пайдаланушы бұрыннан тіркелген', // С draft
  'err.UNAVAILABLE': 'Сервер уақытша қолжетімсіз. Кейінірек қайталаңыз.', // С draft
  'err.PAYLOAD_TOO_LARGE': 'Сұрау тым үлкен. Көлемін азайтып, қайталаңыз.', // С draft
  'err.CMD_SEQ_EXHAUSTED': 'Қарғыбау пәрмендерінің санауышы таусылды. Қолдау қызметіне хабарласыңыз.', // Н draft
  'err.RATE_LIMITED': 'Сұраныс тым көп, кейінірек қайталаңыз', // С draft
  'err.VALIDATION': 'Енгізілген деректерді тексеріңіз', // С draft
  'err.LORA_TEST_NOT_SUPPORTED': 'Бұл қарғыбау LoRa арқылы жұмыс істейді және сынақ сигналын қабылдамайды. Қайталаудың қажеті жоқ.', // Н draft
  'err.network': 'Сервермен байланыс жоқ. Интернетті тексеріп, қайталаңыз.', // С draft
  'err.generic': 'Әрекет орындалмады. Кейінірек қайталаңыз.', // С site

  // --- navigation
  'nav.map': 'Карта', // В glossary
  'nav.herd': 'Табын', // В glossary
  'nav.alerts': 'Ескертулер', // С glossary
  'nav.collars': 'Қарғыбаулар', // Н site
  'nav.badgeUnknown': 'белсенділер саны белгісіз', // Н draft
  'demo.banner.AUTO': 'Демо: автоматты симуляция. Деректер нақты емес.', // С draft
  'demo.banner.MANUAL': 'Демо: пилоттық режим. Деректер нақты емес.', // С draft
  'notice.save.restartLogin': 'Кіруді осы құрылғыда сақтау мүмкін болмады. Қазір бәрі жұмыс істейді, бірақ қайта қосқаннан кейін қайта кіру керек.', // Н draft
  'notice.save.oldMayReturn': 'Кіруді сақтау мүмкін болмады, ал бұрынғысы өшпеді. Қайта қосқанда бұрынғы тіркелгі ашылуы мүмкін: кімдікі екенін тексеріңіз.', // Н draft
  'login.waking': 'Сервер оянып жатыр, бұл бір минутқа дейін созылуы мүмкін…', // Н draft
  'auth.signingOut': 'Тіркелгіден шығып жатырмыз…', // Н draft
  'count.loading': 'жүктелуде', // Н draft
  'count.unavailable': 'дерек жоқ', // Н draft
  'count.outdated': 'дерек ескірген', // Н draft
  'snapshot.from': 'Серверімен байланыс жоқ. Соңғы синхрондау кезінде осы құрылғыда сақталған деректер көрсетілген: {time}. Жануарлар мен базалардың қазіргі күйі белгісіз.', // Н draft
  'snapshot.saveFailed': 'Құрылғыға сақтау мүмкін болмады: байланыссыз бұл деректер ашылмайды.', // Н draft
  'login.err.timeout': 'Сервер уақытында жауап бермеді. Ол әлі оянып жатқан болар: қайталаңыз.', // Н draft
  'login.signOutIssue': 'Шығу қолданбаны қайта қосқаннан кейін сақталмауы мүмкін: осы құрылғыдағы кіру деректерін өшіру мүмкін болмады.', // Н draft
  'login.signOutRetry': 'Шығуды қайталау', // Н draft
  'login.restoreIssue': 'Сақталған кіруді оқу мүмкін болмады. Ол өшірілген жоқ: қайталаңыз немесе қайта кіріңіз.', // Н draft
  'notice.mode.checking': 'Ферманың деректер режимін тексеріп жатырмыз…', // Н draft
  'notice.mode.failed': 'Ферманың деректер режимін тексеру мүмкін болмады. Деректердің бір бөлігі демонстрациялық болуы мүмкін.', // Н draft

  // --- roles
  'role.OWNER': 'Ферма иесі', // С site
  'role.WORKER': 'Жұмысшы', // С site

  // --- login / register
  'login.subtitle': 'Спутник арқылы мал жаюды басқару', // Н draft
  'login.name': 'Атыңыз', // С site
  'login.farmName': 'Ферма атауы (міндетті емес)', // С site
  'login.farmName.a11y': 'Ферма атауы', // С site
  'login.email': 'Email', // В site
  'login.password': 'Құпиясөз', // С site
  'login.submit': 'Кіру', // В site
  'login.register': 'Аккаунт құру', // С draft
  'login.toRegister': 'Аккаунт құру', // С draft
  'login.showPassword': 'Құпиясөзді көрсету', // Н draft
  'login.hidePassword': 'Құпиясөзді жасыру', // Н draft
  'login.toLogin': 'Аккаунтыңыз бар ма? Кіру', // С site
  'login.err.credentials': 'Email мен құпиясөзді енгізіңіз', // С draft
  'login.err.name': 'Атыңызды көрсетіңіз', // С site
  'login.err.passwordShort': 'Құпиясөз кемінде 8 таңбадан тұруы керек', // С draft
  'login.err.passwordLong': 'Құпиясөз тым ұзын: 72 байттан аспауы керек (латынша 72 таңба, кириллицамен 36)', // Н draft

  // --- settings
  'settings.title': 'Баптаулар', // С glossary
  'settings.farm': 'Ферма', // В site
  'settings.role': 'Сіздің рөліңіз: {role}', // С draft
  'settings.account': 'Аккаунт', // В site
  'settings.access': 'Қолжетімділік', // С draft
  'settings.workerEdit': 'Жұмысшы шекараларды өзгерте алады', // С site
  'settings.ownerOnly': 'Өзгертуді тек ферма иесі жасай алады.', // С draft
  'settings.changeFarm': 'Ферманы ауыстыру', // С draft
  'settings.logout': 'Аккаунттан шығу', // С draft
  'settings.logoutAll': 'Барлық құрылғылардан шығу', // Н draft
  'settings.logoutAll.title': 'Барлық құрылғылардан шығу керек пе?', // Н draft
  'settings.logoutAll.body': 'Барлық басқа телефондар мен браузерлер аккаунттан шығады. Бұл телефон жүйеде қалады.', // Н draft
  'settings.logoutAll.ok': 'Барлығынан шығу', // Н draft
  'settings.logoutAll.done': 'Басқа құрылғылар аккаунттан шықты', // Н draft

  // --- shared states and statuses
  'demo.badge': 'Демо', // В site
  'status.ok': 'Қорада', // Н draft
  'status.danger': 'Қорадан тыс', // Н draft
  'status.warning': 'Назар аудару керек', // С glossary
  'status.offline': 'Байланыс жоқ', // В glossary
  'status.unknown': 'Күйі белгісіз', // С draft
  'conn.ONLINE': 'Байланыста', // В site
  'conn.OFFLINE': 'Байланыс жоқ', // В glossary
  'conn.UNASSIGNED': 'Байланбаған', // С site
  'conn.unknown': 'Күйі белгісіз', // С draft

  // --- farm select
  'farm.title': 'Фермаңызды таңдаңыз', // С draft
  'farm.empty': 'Сізде бірде-бір фермаға қолжетімділік жоқ.', // С draft

  // --- shared words
  'common.profile': 'Профиль', // В glossary
  'common.noData': 'дерек жоқ', // С site
  'common.unbound': 'Байланбаған', // С site
  'pen.default': 'Қора', // С glossary
  'pen.none': 'Қорасыз', // Н draft
  'species.CATTLE': 'Сиыр', // В glossary
  'species.HORSE': 'Жылқы', // В glossary
  'species.CAMEL': 'Түйе', // В glossary
  'species.SHEEP': 'Қой', // В glossary
  'species.GOAT': 'Ешкі', // В glossary

  // --- positions headline
  'headline.outside': 'Қорадан тыс: {n}', // С draft
  'headline.unknown': 'Малдың орны белгісіз немесе ескірген.', // С site
  'headline.gatewayNamed': '«{name}» станциясымен байланыс үзілген уақыт: {when}.', // Н draft
  'headline.gateway': 'Станция байланыста емес.', // С site
  'headline.staleName': 'Жаңа дерек жоқ: {name}', // Н draft
  'headline.staleMany': { one: 'Жаңа дерек жоқ: {n} жануар', few: 'Жаңа дерек жоқ: {n} жануар', many: 'Жаңа дерек жоқ: {n} жануар', other: 'Жаңа дерек жоқ: {n} жануар' }, // Н draft
  'headline.stale': 'Қарғыбаулардан жаңа деректер жоқ: {n}.', // С site
  'headline.critical': 'Белсенді шұғыл хабарлама бар.', // С site
  'headline.since': 'Соңғы деректер алынған уақыт: {when}.', // Н draft
  'headline.confirmed': 'Орнында екені расталған мал саны: {confirmed}/{total}.', // С draft
  'headline.noCollar': 'Қарғыбаусыз: {n}.', // С site
  'headline.noPen': 'Қорасыз: {n}.', // С site

  // --- herd
  'herd.title': 'Табын', // В glossary
  'herd.detail.empty': 'Карточкасын көру үшін тізімнен жануарды таңдаңыз.', // Н draft
  'herd.detail.emptyTitle': 'Жануар таңдалмаған', // Н draft
  'herd.detail.goneTitle': 'Жануар қолжетімсіз', // Н draft
  'herd.detail.gone': 'Бұл жануар енді қолжетімсіз: тізімде жоқ. Басқасын таңдаңыз.', // Н draft
  'herd.select': 'Таңдау', // С draft
  'herd.fab': 'Жануар қосу', // Н draft
  'herd.empty.add': 'Жануар қосу', // Н draft
  'herd.search.placeholder': 'Лақап аты немесе бирка', // С site
  'herd.search.a11y': 'Жануарды іздеу', // С site
  'herd.chip.all': 'Барлығы', // В site
  'herd.rowSub': 'Сырға {tag} · {pen}', // С draft
  'herd.rowTag': 'Сырға {tag}', // С draft
  'herd.selected': 'Таңдалды: {n}', // С draft
  'herd.steer': 'Ауыстыру', // С glossary
  'herd.empty.emptyHerd': 'Табында мал жоқ', // С existing
  'herd.empty.emptyHerdHint': 'Алғашқы жануарды қосыңыз: лақап аты мен сырға нөмірі.', // Н draft
  'herd.empty.noSearchMatches': 'Іздеу бойынша мал табылмады', // С existing
  'herd.empty.noStatusMatches': 'Таңдалған күйдегі мал жоқ', // С existing
  'herd.clearFilters': 'Сүзгілерді тазалау', // С existing

  // --- map
  'map.farmDefault': 'Ферма', // В site
  'map.demoName': '{name} (демо)', // В site
  'map.farmButton': '{name}: ферманы ауыстыру', // С draft
  'map.empty': 'Координаталары бар қоралар мен жануарлар жоқ', // С draft
  'map.emptyFarm': 'Қоралар мен жануарлар әзірге жоқ.', // Н draft
  'map.empty.draw': 'Қора сызу', // Н draft
  'gw.readFailed': 'Базалардың күйін оқу мүмкін болмады: байланыс туралы мәліметтер толық болмауы мүмкін.', // Н draft
  'map.hint.selected': 'Таңдалды: {name}. Қою үшін картаға тиіңіз немесе сүйреңіз', // Н draft
  'map.hint.drag': 'Жануарды сүйреңіз', // С draft
  'map.tooSmall': 'Картаға жануар қою үшін орын тым аз. Панельді жиыңыз немесе терезені үлкейтіңіз.', // Н draft
  'map.place.invalid': 'Мұнда қою мүмкін емес: картаның көрінетін бөлігін түртіңіз.', // Н draft
  'map.sheet.title': 'Қорытынды', // Н draft
  'map.sheet.expand': 'Қорытындыны жаю', // Н draft
  'map.sheet.collapse': 'Қорытындыны жию', // Н draft
  'map.unplaced': 'Картада жоқ (таңдаңыз, сосын картаға тиіңіз)', // Н draft
  'map.more': '+{n}', // Н draft
  'map.far.chip': '{name} · {dist}', // Н draft
  'map.far.a11y': 'Картадан тыс: {name}, {dist}. Картада көрсету', // Н draft
  'map.far.m': 'м', // Н draft
  'map.far.km': 'км', // Н draft
  'outside.line': 'Қорадан {dist} қашықтықта, {dir}', // Н draft
  'herd.rowOut': 'Сырға {tag} · {line}', // Н draft
  'outside.short': 'Қорадан {dist} қашықтықта', // Н draft
  'outside.withSignal': '{line} · сигнал {ago}', // Н draft
  'outside.dir.N': 'солтүстікте', // Н draft
  'outside.dir.NE': 'солтүстік-шығыста', // Н draft
  'outside.dir.E': 'шығыста', // Н draft
  'outside.dir.SE': 'оңтүстік-шығыста', // Н draft
  'outside.dir.S': 'оңтүстікте', // Н draft
  'outside.dir.SW': 'оңтүстік-батыста', // Н draft
  'outside.dir.W': 'батыста', // Н draft
  'outside.dir.NW': 'солтүстік-батыста', // Н draft
  'map.sheet.problems': 'Назар аударуды қажет етеді', // Н draft
  'map.out.one': '{name} қорадан тыс', // Н draft
  'map.out.many': 'Қорадан тыс: {n}', // Н draft
  'map.lost.one': '{name}: байланыс жоқ, {ago}', // Н draft
  'map.lost.many': 'Байланыс жоқ: {n}', // Н draft
  'pens.sheetDelivery': 'Шекара {n}/{m} қарғыбауға жетті', // Н draft
  'map.base.unavailable': 'Карта фонсыз. Жануарлар мен қора бос өрісте көрсетілген.', // Н draft
  'map.base.unavailable.short': 'Карта фонсыз', // Н draft
  'map.ctl.zoomIn': 'Картаны жақындату', // Н draft
  'map.ctl.zoomOut': 'Картаны алыстату', // Н draft
  'map.ctl.showHerd': 'Табынды көрсету', // Н draft
  'map.sel.seen': 'Соңғы сигнал: {ago}', // Н draft
  'map.sel.stale': 'Орын ескіруі мүмкін: қарғыбау көптен бері байланысқа шықпады.', // Н draft
  'map.sel.unconfirmed': 'Орын қарғыбаумен расталмаған.', // Н draft
  'map.sel.noPosition': 'Бұл жануардың картада орны жоқ.', // Н draft
  'map.sel.hereOn': 'Осында қою', // Н draft
  'map.sel.hereOff': 'Қоюды болдырмау', // Н draft
  'map.sel.close': 'Таңдауды алып тастау', // Н draft
  'map.hint.placeNative': 'Қою үшін картаға тиіңіз: {name}', // Н draft
  'map.hint.selectedNative': 'Таңдалды: {name}. «Осында қою» батырмасын басып, картаға тиіңіз.', // Н draft
  'map.skipped': 'Координаталары қате болғандықтан картада көрсетілмеді: {n}', // Н draft
  'map.a11y.animal': '{name}, {status}', // Н draft
  'map.a11y.stale': '{name}, {status}, орын ескіруі мүмкін', // Н draft
  'map.a11y.unconfirmed': '{name}, {status}, орын расталмаған', // Н draft
  'sim.zone': '{zone} аймағы', // Н draft
  'sim.zone.GREEN': 'жасыл', // С draft
  'sim.zone.YELLOW': 'сары', // С draft
  'sim.zone.ORANGE': 'қызғылт сары', // С draft
  'sim.zone.RED': 'қызыл', // С draft
  'sim.zone.ESCAPE': 'қашу', // С site
  'sim.zone.UNKNOWN': 'белгісіз', // С draft
  'sim.effect.sound': 'дыбыс', // В site
  'sim.effect.vibrate': 'діріл', // С site
  'sim.sent': 'Орын жіберілді: {details}', // С draft

  // --- animal profile
  'profile.back': 'Табын тізіміне', // С site
  'profile.tagLabel': 'Сырға', // С draft
  'profile.pen': 'Қазіргі қора', // С draft
  'profile.collar': 'Қарғыбау', // Н site
  'profile.more': 'Толығырақ', // Н draft
  'profile.coords': 'Координаттар', // С draft
  'profile.pulse': 'Тамыр соғуы', // С site
  'profile.link': 'Соңғы сигнал', // Н draft
  'profile.onMap': 'Картада', // Н draft
  'profile.onMap.a11y': 'Картада көрсету: {name}', // Н draft
  'profile.check': 'Тексеру', // Н draft
  'profile.bpm': '{n} соғу/мин', // С site
  'profile.showMap': 'Картада көрсету', // Н draft
  'profile.steer': 'Жануарды ауыстыру', // Н draft
  'profile.unbind': 'Қарғыбауды ажырату', // С site
  'profile.bindTitle': 'Қарғыбауды байлау', // С site
  'profile.noFree': 'Бос қарғыбау жоқ. Иесі қарғыбауды «Қарғыбаулар» бөлімінде код арқылы қосады.', // С site
  'profile.bind': 'Байлау', // С site
  'profile.testTitle': 'Қарғыбауды сынау', // С site
  'profile.testHint': 'Сынақ сигналы серверде кезекке қойылады. Қарғыбау оны келесі байланысқа шыққанда алады.', // С site
  'profile.speaker': 'Сол жақ динамик', // С site
  'profile.testSpeaker': 'Динамикті сынау', // С draft
  'profile.motor': 'Діріл моторы', // Н draft
  'profile.testVibro': 'Дірілді сынау', // С draft
  'profile.needBind': 'Сынақ сигналын жіберу үшін қарғыбауды байлаңыз.', // С draft
  'profile.bindNoRight': 'Қарғыбауды байлауды және ағытуды иесі немесе шекараны өзгертуге құқығы бар жұмысшы жасай алады.', // Н draft
  'profile.queued': 'Команда кезекке қойылды. Қарғыбау оны келесі байланысқа шыққанда орындайды.', // С site
  'profile.bound': 'Қарғыбау байланды', // С site
  'profile.unbound': 'Қарғыбау ажыратылды', // С site

  // --- add animal
  'add.title': 'Жануар қосу', // С glossary
  'add.name': 'Лақап аты', // С site
  'add.tag': 'Сырға нөмірі', // С draft
  'add.breed': 'Тұқымы', // Н draft
  'add.species': 'Түрі', // С site
  'add.optional': 'Міндетті емес', // Н draft
  'add.pen.pick': 'Қораны таңдаңыз', // Н draft
  'add.err.name': 'Жануардың атын көрсетіңіз', // Н draft
  'add.err.tag': 'Сырға нөмірін көрсетіңіз', // Н draft
  'add.pen': 'Қора', // Н draft
  'add.save': 'Сақтау', // В glossary

  // --- alerts
  'alerts.filter.a11y': 'Ескерту түрі', // С site
  'map.attribution': '© OpenFreeMap · OpenMapTiles · OpenStreetMap', // С draft
  'map.attribution.openFailed': 'Сілтемені ашу мүмкін болмады. Мекенжайы: openstreetmap.org/copyright', // Н draft
  'alerts.chip.return': 'Оралды', // Н draft
  'alerts.filter.all': 'Барлығы', // В site
  'alerts.filter.other': 'Басқа', // С draft
  'alerts.filterCaption': 'Жүктелген жазбалар бойынша сүзгі', // Н draft
  'alerts.empty.noMatchLoaded': 'Жүктелген жазбаларда сәйкестік жоқ', // С draft
  'alerts.empty.noneOfType': 'Бұл түрдегі ескертулер жоқ', // С draft
  'alerts.empty.none': 'Ескертулер жоқ', // С site
  'alerts.loopIncomplete': 'Тарих толық жүктелген жоқ', // С draft
  'alerts.reload': 'Қайта жүктеу', // С draft
  'alerts.moreFailed': 'Жалғасын жүктеу мүмкін болмады', // С draft
  'alerts.loadMore': 'Тағы жүктеу', // С draft
  'alerts.stale': 'Жаңарту мүмкін болмады, тізім ескірген болуы мүмкін', // С draft
  'alerts.ack': 'Растау', // Н draft
  'alerts.close': 'Ескертуді жабу', // Н draft
  'alerts.err.closed': 'Ескерту бұрын жабылған', // С draft
  'alerts.detail.empty': 'Тізімнен оқиғаны таңдаңыз', // Н draft
  'alerts.detail.emptyTitle': 'Оқиға таңдалмаған', // Н draft
  'alerts.empty.hint': 'Жануар шекарадан шықса немесе қарғыбау байланысын жоғалтса, оқиға осы жерде пайда болады.', // Н draft
  'alerts.onMap.a11y': 'Оқиға орнын картада көрсету', // Н draft
  'profile.open': 'Профильді ашу', // Н draft
  'alerts.detail.stale': 'Бұл оқиға тізімнің соңғы жаңартуында жоқ. Оның соңғы белгілі көшірмесі көрсетілген; ол қайта шыққанша әрекеттер өшірулі.', // Н draft
  'alerts.f.time': 'Уақыты', // Н draft
  'alerts.f.kind': 'Түрі', // Н draft
  'alerts.f.animal': 'Жануар', // Н draft
  'alerts.f.pen': 'Қора', // Н draft
  'alerts.f.place': 'Оқиға орны', // Н draft
  'alerts.f.placeNote': 'Оқиғаның өз координаттары, жануардың қазіргі орны емес', // Н draft
  'alerts.f.placeNone': 'Бұл оқиғада координаттар жоқ', // Н draft
  'alerts.f.status': 'Күйі', // Н draft
  'alerts.f.base': 'База', // Н draft
  'alerts.f.baseSeen': 'Базаның соңғы сигналы', // Н draft
  'alerts.f.baseNone': 'Бұл оқиғада база туралы мәлімет жоқ. Оның күйін «Қарғыбаулар» қойындысынан қараңыз.', // Н draft
  'alerts.f.none': 'дерек жоқ', // Н draft
  'alerts.status.ACTIVE': 'Белсенді', // Н draft
  'alerts.status.ACKNOWLEDGED': 'Расталды', // Н draft
  'alerts.status.RESOLVED': 'Жабылды', // Н draft
  'alerts.status.unknown': 'Күйі белгісіз', // Н draft
  'alertType.GEOFENCE_BREACH': 'Шекарадан шықты', // В site
  'alertType.GEOFENCE_RETURN': 'Шекараға оралды', // С site
  'alertType.DEVICE_OFFLINE': 'Қарғыбаумен байланыс жоқ', // С draft
  'alertType.DEVICE_RESTORED': 'Байланыс қалпына келді', // С site
  'alertType.SIGNAL_LIMIT_REACHED': 'Сигнал лимитіне жетті', // В site
  'alertType.GPS_LOST': 'GPS жоқ', // Н site
  'alerts.gw.offline': '{name}: байланыс жоқ', // Н draft
  'alerts.gw.restored': '{name}: қайтадан байланыста', // Н draft
  'alertType.GATEWAY_OFFLINE': 'Станция байланыста емес', // С site
  'alertType.GATEWAY_RESTORED': 'Станциямен байланыс қалпына келді', // С site
  'alertType.COLLAR_AUTONOMOUS': 'Қарғыбау дербес жұмыс істеп тұр', // С site
  'alertType.CONFIG_STALE': 'Қарғыбау қора өзгерісін растаған жоқ', // С site
  'alertType.BATTERY_LOW': 'Қарғыбаудың заряды аз', // С site
  'alertType.PROTECTION_WEAK': 'Қорғаныс әлсіреген', // Н draft
  'collars.protectionWeak': 'Қорғаныс әлсіреген: қарғыбау қазір шекараны дәл бақылай алмайтынын хабарлады. Сигнал кешігуі немесе келмеуі мүмкін.', // Н draft
  'collars.protectionWeakSince': 'Қорғаныс {when} бастап әлсіреген: қарғыбау қазір шекараны дәл бақылай алмайтынын хабарлады. Сигнал кешігуі немесе келмеуі мүмкін.', // Н draft
  'alertType.other': 'Басқа оқиға', // С site

  // --- collars and bases
  'collars.title': 'Қарғыбаулар', // Н draft
  'collars.fab': 'Қарғыбау қосу', // Н draft
  'collars.code.a11y': 'Қарғыбау коды, 8 сан', // С site
  'collars.code.label': 'Қарғыбау коды', // Н draft
  'collars.code.help': '8 цифр', // Н draft
  'collars.err.code': 'Қарғыбау коды 8 цифрдан тұруы керек', // С draft
  'collars.addSubmit': 'Қарғыбау қосу', // С site
  'collars.added': '{code} қарғыбауы сәтті қосылды', // С site
  'collars.empty': 'Қарғыбаулар әзірге жоқ', // С site
  'collars.empty.hint': 'Қарғыбауды 8 таңбалы код бойынша қосыңыз.', // Н draft
  'collars.detail.emptyTitle': 'Құрылғы таңдалмаған', // Н draft
  'collars.detail.empty': 'Тізімнен қарғыбау немесе базаны таңдаңыз', // Н draft
  'collars.detail.gone': 'Бұл қарғыбау енді қолжетімсіз', // Н draft
  'collars.form.title': 'Жаңа қарғыбау', // Н draft
  'collars.code.count': '{n}/8', // Н draft
  'collars.f.code': 'Код', // Н draft
  'collars.f.connection': 'Байланыс', // Н draft
  'collars.f.lastPacket': 'Қарғыбаудың соңғы сигналы', // Н draft
  'collars.f.lastPosition': 'Жануардың соңғы орны', // Н draft
  'collars.f.lastPositionNone': 'Орны жоқ', // Н draft
  'collars.f.lastPositionUnbound': 'Қарғыбау жануарға тіркелмеген', // Н draft
  'collars.f.voltage': 'Кернеу', // Н draft
  'collars.f.volts': '{v} В, өлшенген уақыты: {when}', // Н draft
  'collars.lastPacketLine': 'Соңғы сигнал: {when}', // Н draft
  'collars.rowCode': 'Қарғыбау {code}', // Н draft
  'collars.f.binding': 'Тіркеу', // Н draft
  'collars.f.firmware': 'Микробағдарлама', // Н draft
  'collars.f.transport': 'Арна', // Н draft
  'collars.f.signal': 'Сигнал', // Н draft
  'collars.f.interval': 'Күтілетін аралық', // Н draft
  'collars.f.sec': '{n} с', // Н draft
  'collars.f.none': 'дерек жоқ', // Н draft
  'collars.tr.WIFI': 'Wi-Fi', // Н draft
  'collars.tr.LORA': 'LoRa, база арқылы', // Н draft
  'collars.tr.CELL': 'Ұялы желі', // Н draft
  'collars.mode.AUTO': 'Автоматты', // Н draft
  'collars.mode.MANUAL': 'Қолмен', // Н draft
  'collars.mode.GPS_MANUAL': 'GPS қолмен', // Н draft
  'collars.f.mode': 'Басқару режимі', // Н draft
  'gw.f.link': 'Байланыс', // Н draft
  'gw.f.lastHeartbeat': 'Соңғы сигнал', // Н draft
  'gw.f.channel': 'Арна', // Н draft
  'gw.f.queue': 'Кезек', // Н draft
  'gw.f.firmware': 'Микробағдарлама', // Н draft
  'gw.f.place': 'База орны', // Н draft
  'gw.f.placeNone': 'Берілмеген', // Н draft
  'gw.f.heard': 'Естіген қарғыбаулар', // Н draft
  'gw.f.heardNone': 'Ешқайсысы', // Н draft
  'gw.f.heardRow': '{code}{animal}, {when}', // Н draft
  'gw.title': 'Станциялар', // Н draft
  'gw.a11y': 'Станциялар', // С site
  'gw.link.ONLINE': 'Байланыста', // В site
  'gw.link.OFFLINE': 'Байланыс жоқ', // В site
  'gw.link.NEVER_SEEN': 'Әлі байланысқа шыққан жоқ', // С site
  'gw.link.unknown': 'Күйі белгісіз', // С draft
  'gw.bh.CELL': 'Ұялы желі', // С site
  'gw.bh.WIFI': 'Wi-Fi', // В site
  'gw.bh.ETHERNET': 'Кабель (Ethernet)', // С site
  'gw.bh.UNKNOWN': 'Анықталмаған', // С site
  'gw.rssi': '{n} дБм', // С site
  'gw.rowSub': '{link} · {channel} · ести алатын қарғыбау: {heard}', // Н draft
  'gw.never': 'ешқашан', // С site
  'gw.offlineNote': 'Станция байланыста емес: оның қарғыбауларының деректері келмейді және ескірген болуы мүмкін.', // С draft
  'gw.unknownOwner': 'Белгісіз кодтар естіледі: {codes}. Бұл сіздің қарғыбауыңыз болса, оны «Қарғыбау» батырмасымен қосыңыз.', // Н draft
  'gw.unknownWorker': 'Белгісіз кодтар естіледі: {codes}. Кодты тек ферма иесі қабылдай алады.', // Н draft
  'mode.title': 'Режим', // С draft
  'mode.REAL': 'Нақты', // С draft
  'mode.MANUAL': 'Демо: қолмен орналастыру', // Н draft
  'mode.AUTO': 'Демо: автоматты симуляция', // Н draft
  'mode.current': 'Деректер режимі: {mode}. Өзгертуді тек иесі жасай алады.', // С draft
  'mode.simDisabled': 'Демо-режимдер қазір қолжетімсіз.', // С draft
  'mode.realHint': 'Тек нақты қарғыбаулардың деректері көрсетіледі.', // С draft
  'mode.confirm.title': 'Нақты режимге қайту керек пе?', // С draft
  'mode.confirm.body': 'Барлық демо-деректер (жануарлар, қора, ескертулер) жойылады. Нақты деректерге әсер етпейді.', // С draft
  'mode.confirm.ok': 'Демоны жойып, қайту', // С draft
  'mode.demo.title': 'Демо режимін қосу керек пе?', // Н draft
  'mode.demo.body': 'Фермаға сынақ жануарлар мен оқиғалар қосылады. Нақты деректерге әсер етпейді, нақты режимге кез келген уақытта қайта аласыз.', // Н draft
  'mode.demo.ok': 'Демоны қосу', // Н draft
  'mode.demo.on': 'Демо режимі қосулы', // Н draft
  'mode.demo.show': 'Ашу', // Н draft
  'mode.demo.row': 'Көрсетілім', // Н draft
  'mode.running': 'Симуляция жүріп жатыр', // С draft
  'mode.stopped': 'Симуляция тоқтатылған', // С draft
  'mode.simStats': '{state} · жануарлар: {animals} · демо-ескертулер: {alerts}', // С draft
  'mode.until': 'Автотоқтату: {time}', // Н draft
  'mode.speed': 'Жылдамдық', // В draft
  'mode.stop': 'Тоқтату', // В draft
  'mode.start': 'Іске қосу', // В draft
  'mode.reset': 'Сценарийді қайта бастау', // С draft
  'mode.demoAnimal': 'Демо-жануар', // С draft
  'mode.addDemo': 'Демо-жануар қосу', // Н draft
  'mode.position': 'Орны: {pos}', // С draft
  'mode.posUnset': 'берілмеген', // С draft
  'mode.lat': 'Ендік', // В draft
  'mode.lng': 'Бойлық', // В draft
  'mode.sendPos': 'Орынды жіберу', // С draft
  'mode.toBorder': 'Шекараға', // С draft
  'mode.beyond': 'Шекарадан тыс', // С draft
  'mode.events': 'Оқиғалар', // В draft
  'mode.event.BREACH': 'Шекарадан шығу', // С draft
  'mode.event.ESCAPE': 'Қашу', // В draft
  'mode.event.RETURN': 'Қайту', // С draft
  'mode.event.GPS_LOST': 'GPS жоғалды', // Н draft
  'mode.event.COLLAR_OFFLINE': 'Қарғыбау үнсіз', // Н draft
  'mode.event.COLLAR_ONLINE': 'Байланыс бар', // С draft
  'mode.response': 'Қарғыбауға жауап: {details}', // С draft
  'mode.distance': 'шекараға дейін {m} м', // С draft
  'mode.posSent': 'Орын жіберілді', // С draft
  'mode.eventDone': 'Оқиға орындалды', // С draft
  'mode.added': 'Қосылды: {name}', // С draft
  'mode.err.coords': 'Ендік пен бойлықты дұрыс енгізіңіз', // С draft
  'mode.err.noPos': 'Алдымен жануардың орнын жіберіңіз', // С draft
  'mode.err.noBorder': 'Қорада шекара жоқ', // С draft
  'steer.title': 'Табынды ауыстыру', // Н draft
  'steer.noRight': 'Табынды ауыстыру иесіне немесе шекараны өзгертуге құқығы бар жұмысшыға қолжетімді.', // Н draft
  'steer.emptyNoPens': 'Алдымен қора жасау керек: ауыстыратын жер жоқ.', // С draft
  'steer.emptyNoAnimals': 'Фермада әзірге жануар жоқ.', // Н draft
  'steer.stepOf': '{n}-қадам (барлығы 3)', // С draft
  'steer.who': 'Қай малды ауыстырамыз?', // Н draft
  'steer.where': 'Қайда', // С draft
  'steer.review': 'Тексеріңіз', // С draft
  'steer.animals': { one: '{n} жануар', other: '{n} жануар' }, // В draft
  'steer.src.pen': '«{pen}» қорасынан {n}', // Н draft
  'steer.src.none': 'қорасыз {n}', // Н draft
  'steer.moved': '{animals} «{pen}» қорасына ауыстырылды', // С draft
  'steer.savedNote': 'Сервер жаңа қораны сақтады. Қарғыбау келесі байланысқа шыққанда жаңа шекараны алады.', // С draft
  'steer.alreadyThere': '{animals} бұл қорада болған, оларға команда жіберілмеді.', // С draft
  'steer.offlineNow': 'Қазір байланыссыз: {n}', // С draft
  'steer.offlineNames': '{names}. Олар қораға қайта тағайындалды, қарғыбау байланысқа шыққанда жаңа шекараны алады.', // С draft
  'steer.partFailed': 'Бір бөлігі жіберілмеді: {animals}', // С draft
  'steer.retryThem': 'Олар үшін қайталау', // С draft
  'steer.undone': 'Қайтарылды: {animals}', // С draft
  'steer.undoneNote': 'Жануарлар қайтадан бұрынғы қораларында.', // С draft
  'steer.undoOffline': 'Қазір байланыссыз: {names}. Олар байланысқа шыққанда бұрынғы шекараны алады.', // С draft
  'steer.undoPartial': 'Барлық жануар қайтарылған жоқ: {error} Қайтарылғаны: {animals}.', // Н draft
  'steer.noUndoAll': 'Кері қайтаруға болмайды: бұл жануарлардың қорасы болмаған.', // С draft
  'steer.noUndoSome': '{animals} бұрынғы қорасыз, оларды кері қайтаруға болмайды.', // Н draft
  'steer.noUndoDone': '{animals} бұрынғы қорасыз, қайтару мүмкін болмады: олардың қорасы болмаған.', // Н draft
  'steer.retryUndo': 'Қайтаруды қайталау', // С draft
  'steer.undo': 'Кері қайтару', // С draft
  'steer.done': 'Дайын', // В draft
  'steer.filterAll': 'Барлығы', // В draft
  'steer.noPen': 'Қорасыз', // С draft
  'steer.selectHerd': 'Бүкіл табын', // С draft
  'steer.selectShown': 'Көрсетілгендерді таңдау', // С draft
  'steer.clear': 'Тазалау', // С draft
  'steer.penEmpty': 'Бұл қорада жануар жоқ.', // С draft
  'steer.selected': 'Таңдалды: {n}', // С draft
  'steer.selectOne': 'Таңдалды: {n}. Кемінде бір жануарды белгілеңіз.', // С draft
  'steer.next': 'Әрі қарай', // В draft
  'steer.nowInPen': 'Қазір қорада: {n}', // С draft
  'steer.pickPen': 'Қораны таңдаңыз.', // С draft
  'steer.summary': '{animals}: {sources} → «{pen}»', // С draft
  'steer.allThere': 'Таңдалған жануарлардың бәрі «{pen}» қорасында. Басқа қораны немесе басқа жануарларды таңдаңыз.', // С draft
  'steer.someThere': '{animals} «{pen}» қорасында, оларға тиіспейміз.', // С draft
  'steer.knownOffline': 'Тізім деректері бойынша байланыссыз: {n}', // Н draft
  'steer.knownOfflineNote': '{names}. Олар да қайта тағайындалады және қарғыбау байланысқа шыққанда жаңа шекараны алады.', // С draft
  'steer.failedRetry': 'Ауыстыру орындалмады, қайталауға болады. Себебі: {error}', // Н draft
  'steer.start': 'Ауыстыруды бастау', // Н draft

  // --- next screens (N1): fence delivery, pens, freshness, track
  'fresh.live': 'Жаңа ғана жаңартылды', // Н draft
  'fresh.at': 'Деректер: {when}', // Н draft
  'fresh.lostAt': 'Байланыс жоқ · деректер: {when}', // Н draft
  'fresh.lostBanner': 'Серверпен байланыс жоқ.', // Н draft
  'dur.d': '{n} күн', // Н draft
  'dur.h': '{n} сағ', // Н draft
  'dur.m': '{n} мин', // Н draft
  'fence.w.synced': 'Шекара қарғыбауда', // Н draft
  'fence.w.pending': 'Қарғыбауды күтуде', // Н draft
  'fence.w.pendingPlain': 'Қарғыбауды күтуде', // Н draft
  'fence.w.changed': 'Қарғыбауды күтуде', // Н draft
  'fence.w.offline': 'Қарғыбауды күтуде: байланыс жоқ', // Н draft
  'fence.w.notbuildable': 'Қарғыбауға сыймайды', // Н draft
  'fence.w.expired': 'Шекараның мерзімі өтті', // Н draft
  'fence.w.rejcrc': 'Қарғыбау шекараны қабылдамады', // Н draft
  'fence.w.rejgeo': 'Қарғыбау шекараны қабылдамады', // Н draft
  'fence.w.rejver': 'Қарғыбау шекараны қабылдамады', // Н draft
  'fence.w.rejother': 'Қарғыбау шекараны қабылдамады', // Н draft
  'fence.w.serveronly': 'Шекараны сервер тексереді', // Н draft
  'fence.w.notprepared': 'Шекара әлі дайындалмаған', // Н draft
  'fence.w.nofence': 'Шекарасыз', // Н draft
  'fence.w.removal': 'Шекара алынды, қарғыбау растаған жоқ', // Н draft
  'fence.w.removed': 'Шекара алынды', // Н draft
  'fence.w.nodata': 'Шекара туралы дерек жоқ', // Н draft
  'fence.d.synced': 'Қарғыбау оны {when} растады.', // Н draft
  'fence.d.syncedNoTime': 'Қарғыбау оны растады.', // Н draft
  'fence.d.until': '{when} дейін жарамды.', // Н draft
  'fence.d.pending': 'Жаңа шекара берілді, қарғыбау оны әлі растаған жоқ. Расталғанға дейін онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.pendingPlain': 'Қарғыбау шекараны әлі растаған жоқ. Расталғанға дейін онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.changed': 'Шекара өзгертілді. Қарғыбау оны байланысқа шыққанда алады. Оған дейін онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.offline': 'Қарғыбау {span} байланыста жоқ. Шекараны байланысқа шыққанда алады.', // Н draft
  'fence.d.offlineNoTime': 'Қарғыбау байланыста жоқ. Шекараны байланысқа шыққанда алады.', // Н draft
  'fence.d.notbuildable': 'Бұл шекараны қарғыбауға жазу мүмкін емес. Онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.expired': 'Расталған шекара {when} дейін жарамды болды. Қарғыбау оны байланысқа шыққанда қайта алады.', // Н draft
  'fence.d.expiredNoTime': 'Расталған шекараның мерзімі өтті. Қарғыбау оны байланысқа шыққанда қайта алады.', // Н draft
  'fence.d.rejcrc': 'Деректер бүлініп жетті{at}. Сервер шекараны қайта ұсынады. Қарғыбауда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.rejgeo': 'Қарғыбау шекараның пішінін қабылдамады{at}. Қайта жіберілмейді. Онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.rejver': 'Қарғыбаудағы нұсқа берілген нұсқамен сәйкес келмеді{at}. Қайта жіберілмейді. Онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.rejother': 'Қарғыбау шекараны қабылдамады{at}. Онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'fence.d.serveronly': 'Бұл қарғыбау әлі станция арқылы байланысқа шыққан жоқ, шекара оған жазылмайды. Қарғыбау байланыста болғанда шекарадан шығуды сервер анықтайды.', // Н draft
  'fence.d.notprepared': 'Сервер бұл қарғыбауға шекараны әлі берген жоқ.', // Н draft
  'fence.d.nofence': 'Жануардың қорасы жоқ.', // Н draft
  'fence.d.removal': 'Қарғыбау байланысқа шыққанша онда бұрынғы шекара қолданылуы мүмкін.', // Н draft
  'fence.d.removed': 'Қарғыбау растады: онда шекара жоқ.', // Н draft
  'fence.d.nodata': 'Сервер қарғыбауда шекара бар-жоғын хабарлаған жоқ.', // Н draft
  'fence.row': 'Қарғыбаудағы шекара', // Н draft
  'pens.title': 'Қоралар', // Н draft
  'pens.back': 'Картаға оралу', // Н draft
  'pens.sheetRow': 'Қоралар', // Н draft
  'pens.sheetRow.a11y': 'Қоралар: {n}. Тізімді ашу', // Н draft
  'pens.animals': { one: '{n} жануар', other: '{n} жануар' }, // Н draft
  'pens.noAnimals': 'Жануар жоқ', // Н draft
  'pens.area': '{n} га', // Н draft
  'pens.tally.count': 'Шекара қарғыбауларда: {n}/{m}', // Н draft
  'pens.tally.rej': 'Қарғыбау шекараны қабылдамады: {n}', // Н draft
  'pens.tally.nb': 'Қарғыбауға сыймайды: {n}', // Н draft
  'pens.tally.unknown': 'Қарғыбаулардағы шекара туралы дерек жоқ', // Н draft
  'pens.tally.server': 'Сервер тексереді: {n}', // Н draft
  'pens.empty': 'Фермада қоралар жоқ', // Н draft
  'pens.empty.hint': 'Картада шекара сызыңыз, сонда қарғыбаулар оны алады.', // Н draft
  'pen.gone': 'Бұл қора табылмады. Мүмкін, ол жойылған.', // Н draft
  'pen.head.count': 'Шекара қарғыбауларға жетті: {n}/{m}', // Н draft
  'pen.head.unknown': 'Қарғыбаулардағы шекара туралы дерек жоқ', // Н draft
  'pen.head.none': 'Қорада жануар жоқ', // Н draft
  'pen.head.server': 'Шекараны сервер тексереді', // Н draft
  'pen.sub.rest': 'Қалғандары шекараны байланысқа шыққанда алады. Оған дейін оларда бұрынғысы қолданылуы мүмкін.', // Н draft
  'pen.sub.saved': 'Шекара серверде сақталды, қарғыбауларда ол әзірге жоқ. Әрқайсысы оны байланысқа шыққанда алады; оған дейін онда бұрынғысы қолданылуы мүмкін.', // Н draft
  'pen.sub.all': 'Соңғы қарғыбау оны {when} растады.', // Н draft
  'pen.sub.allNoTime': 'Барлық қарғыбау шекараны растады.', // Н draft
  'pen.sub.bad': 'Қарғыбаулардың бір бөлігі шекараны қабылдамады. Оларда бұрынғысы қолданылуы мүмкін.', // Н draft
  'pen.sub.unknown': 'Сервер қарғыбаулардың шекараны алғанын хабарлаған жоқ.', // Н draft
  'pen.sub.unknownSome': 'Кейбір қарғыбау үшін шекара туралы дерек жоқ.', // Н draft
  'pen.sub.none': 'Қорада қарғыбауы бар жануарлар пайда болғанда, шекара оларға жеткені осында көрінеді.', // Н draft
  'pen.sub.server': 'Бұл қарғыбаулар әлі станция арқылы байланысқа шыққан жоқ. Шекарадан шығуды сервер анықтайды.', // Н draft
  'pen.waiting': 'Әлі алмағандар', // Н draft
  'pen.noData': 'Дерек жоқ', // Н draft
  'pen.confirmed': 'Растағандар: {n}', // Н draft
  'pen.confirmed.toggle': 'Шекараны растаған қарғыбауларды көрсету', // Н draft
  'pen.confirmed.hide': 'Шекараны растаған қарғыбауларды жасыру', // Н draft
  'pen.rowLast': 'Соңғы сигнал {when}', // Н draft
  'pen.noCollarLine': 'Қарғыбаусыз: {n}', // Н draft
  'pen.serverLine': 'Сервер тексереді: {n}', // Н draft
  'pen.about': 'Қора туралы', // Н draft
  'pen.f.animals': 'Жануарлар', // Н draft
  'pen.f.area': 'Ауданы', // Н draft
  'pen.f.points': 'Нүкте саны', // Н draft
  'pen.collarOpen.a11y': '{name}, {state}. Қарғыбауды ашу', // Н draft
  'profile.track': 'Жануардың жүрген жолы', // Н draft
  'profile.fenceWaits': 'Жаңа шекара қарғыбауды күтуде', // Н draft
  'profile.collar.open.a11y': '{code} қарғыбауын ашу', // Н draft
  'track.title': 'Жүрген жолы', // Н draft
  'track.range.a11y': 'Жол кезеңі', // Н draft
  'track.range.day': '24 сағат', // Н draft
  'track.range.week': '7 күн', // Н draft
  'track.points': { one: '{n} нүкте', other: '{n} нүкте' }, // Н draft
  'track.gaps': { one: '{n} үзіліс', other: '{n} үзіліс' }, // Н draft
  'track.sum.range': '{points} · {from} – {to}', // Н draft
  'track.sum.gaps': '{points} · {gaps}', // Н draft
  'track.line.gps': '{points} · GPS', // Н draft
  'track.line.manual': '{points} · орнын оператор белгілеген', // Н draft
  'track.line.demo': '{points} · демо', // Н draft
  'track.line.unknownSrc': '{points} · дереккөзі белгісіз', // Н draft
  'track.line.unreliable': '{points} · қабылданған уақыт: қарғыбау нақты уақытты білмеген', // Н draft
  'track.line.unlinked': '{points} · нүктелердің арасындағы байланыс белгісіз', // Н draft
  'track.approx': '≈ {when}', // Н draft
  'track.legend.a11y': 'Жол сызығының шартты белгілері', // Н draft
  'track.legend.in': 'қорада', // Н draft
  'track.legend.out': 'қорадан тыс', // Н draft
  'track.outSince': '{when}-ден бері шекара сыртында', // Н draft
  'track.outRange': 'Шекара сыртында {from}–{to}', // Н draft
  'track.outPoint': 'Шекара сыртында', // Н draft
  'track.gap': '{span} нүкте жоқ', // Н draft
  'track.backfill': 'Кейін жіберілген, қарғыбау жадынан', // Н draft
  'track.accuracy': '± {n} м', // Н draft
  'track.seg.toggle': 'Бөлік нүктелері', // Н draft
  'track.seg.hide': 'Бөлік нүктелерін жасыру', // Н draft
  'track.list.a11y': 'Жол бөліктерінің тізімі', // Н draft
  'track.map.a11y': 'Жол картасы: {name}', // Н draft
  'track.empty.day': '24 сағатта нүкте жоқ', // Н draft
  'track.empty.week': '7 күнде нүкте жоқ', // Н draft
  'track.empty.last': 'Жануардың соңғы орны {when} алынған.', // Н draft
  'track.empty.noLast': 'Бұл жануардың орны әлі түскен жоқ.', // Н draft
  'track.empty.more': '7 күнді көрсету', // Н draft
  'track.one.note': 'Нүкте біреу, сондықтан сызық жоқ.', // Н draft
  'track.limit': 'Соңғы 500 нүкте көрсетілген: {when} бастап.', // Н draft
  'track.older': 'Ертерегін жүктеу', // Н draft
  'track.olderFail': 'Ертерегі нүктелерді жүктеу мүмкін болмады.', // Н draft
  'track.olderNone': 'Ертерегі нүкте жоқ.', // Н draft
  'track.error': 'Жолды жүктеу мүмкін болмады.', // Н draft
  'track.errorStale': 'Жолды жаңарту мүмкін болмады. {when} нәтижесі көрсетілген.', // Н draft
  'track.noCollar': 'Жануардың қарғыбауы жоқ, сондықтан жол жоқ.', // Н draft
  'fe.title.new': 'Жаңа қора', // Н draft
  'fe.title.edit': 'Қора шекарасы', // Н draft
  'fe.next': 'Шекараны тексеру', // Н draft
  'fe.put': 'Нүкте қою', // Н draft
  'fe.moveHere': 'Осында көшіру', // Н draft
  'fe.delPoint': '{n}-нүктені жою', // Н draft
  'fe.undo': 'Қадамды болдырмау', // Н draft
  'fe.redo': 'Қадамды қайтару', // Н draft
  'fe.list': 'Тізім', // Н draft
  'fe.fitAll': 'Бүкіл шекараны көрсету', // Н draft
  'fe.cross.a11y': 'Картаның ортасындағы нысана', // Н draft
  'fe.s.empty.t': 'Нысананы қораның бірінші бұрышына келтіріңіз', // Н draft
  'fe.s.empty.s': 'Әзірге нүкте жоқ. Кемінде 3 керек.', // Н draft
  'fe.s.few.t': 'Нүкте саны: {n}', // Н draft
  'fe.s.few.s': 'Жалғастыру үшін кемінде 3 керек.', // Н draft
  'fe.s.ok.t': 'Нүкте саны: {n}/{max}', // Н draft
  'fe.s.ok.area': 'Нүкте саны: {n} · {area}', // Н draft
  'fe.s.next': 'Келесі қабырға: {len}', // Н draft
  'fe.s.few1.s': 'Кемінде 3 нүкте керек. Үзік сызық жаңа нүктенің қайда тұратынын көрсетеді.', // Н draft
  'fe.unit.ha': 'га', // Н draft
  'fe.unit.m2': 'м²', // Н draft
  'fe.s.ok.s': 'Нүктелі сызық жаңа нүктенің қайда тұратынын көрсетеді.', // Н draft
  'fe.s.cross.t': 'Шекара өзін қиып өтеді', // Н draft
  'fe.s.cross.s': '{a}–{b} және {c}–{d} қабырғалары. Нүктені жылжытыңыз немесе қадамды болдырмаңыз.', // Н draft
  'fe.s.max.t': 'Нүкте саны: {n}/{max}', // Н draft
  'fe.s.max.s': 'Қарғыбау бұдан көп сақтамайды. Нүкте қосу үшін басқасын жойыңыз.', // Н draft
  'fe.s.big.t': 'Қора тым үлкен', // Н draft
  'fe.s.big.s': 'Ендік немесе бойлық бойынша 1°-тан артық: қарғыбау мұндай шекараны сақтамайды.', // Н draft
  'fe.s.dup.t': '{a} және {b} нүктелері бір жерде тұр', // Н draft
  'fe.s.dup.s': 'Біреуін жойыңыз.', // Н draft
  'fe.s.zero.t': 'Нүктелер бір сызықта жатыр', // Н draft
  'fe.s.zero.s': 'Қораның ауданы жоқ. Нүктелердің бірін жылжытыңыз.', // Н draft
  'fe.s.anchor.t': 'Қарғыбау полюсқа мұншалықты жақын шекарамен жұмыс істемейді.', // Н draft
  'fe.s.bad.t': 'Шекара жарамсыз', // Н draft
  'fe.s.ro.t': { one: 'Бұл шекарада {n}\u00A0нүкте бар', few: 'Бұл шекарада {n}\u00A0нүкте бар', many: 'Бұл шекарада {n}\u00A0нүкте бар', other: 'Бұл шекарада {n}\u00A0нүкте бар' }, // Н draft
  'fe.s.ro.s': 'Қарғыбау 64-тен артық сақтамайды, сондықтан оны өзгерту мүмкін емес. Жаңасын сызуға болады.', // Н draft
  'fe.s.redraw': 'Қайта сызу', // Н draft
  'fe.s.nearPoint': 'Мұнда {i}-нүкте бар. Жаңасын қою үшін картаны жылжытыңыз.', // Н draft
  'fe.s.nearEdge': 'Бұл {a}–{b} қабырғасының үстінде: нүкте ештеңені өзгертпейді. Картаны жылжытыңыз.', // Н draft
  'fe.s.sel.t': '{i}-нүкте / {n}', // Н draft
  'fe.s.minExisting': 'Сақталған қорада 3 нүктеден кем болмайды', // Н draft
  'fe.c.bad': 'Сан енгізіңіз, мысалы 43.90412', // Н draft
  'fe.c.lat': 'Ендік −90 мен 90 аралығында болуы керек.', // Н draft
  'fe.c.lng': 'Бойлық −180 мен 180 аралығында болуы керек.', // Н draft
  'fe.list.title': 'Шекара нүктелері: {n}', // Н draft
  'fe.pt.a11y': '{i}-нүкте, ендік {lat}, бойлық {lng}', // Н draft
  'fe.pt.edit': 'Өзгерту', // Н draft
  'fe.pt.after': 'Кейін кірістіру', // Н draft
  'fe.pt.onMap': 'Картада', // Н draft
  'fe.pt.del': 'Жою', // Н draft
  'fe.pt.byCoords': 'Координата бойынша нүкте', // Н draft
  'fe.pt.side': '{a}–{b} қабырғасы', // Н draft
  'fe.coords.title': '{i}-нүкте · Координаттар', // Н draft
  'fe.coords.titleNew': 'Жаңа нүкте · Координаттар', // Н draft
  'fe.coords.lat': 'Ендік', // Н draft
  'fe.coords.lng': 'Бойлық', // Н draft
  'fe.coords.hint': 'Градуспен, мысалы 51.61873', // Н draft
  'fe.coords.apply': 'Нүктені көшіру', // Н draft
  'fe.coords.add': 'Нүкте қосу', // Н draft
  'fe.draft.t': 'Жобаны жалғастыру керек пе?', // Н draft
  'fe.draft.body': '«{name}» шекарасының жобасы осы телефонда сақталған: {points}, {when}. Серверде шекара содан бері өзгерген жоқ.', // Н draft
  'fe.draft.bodyNew': 'Жаңа қораның жобасы осы телефонда сақталған: {points}, {when}.', // Н draft
  'fe.draft.stale.t': 'Жоба ескірген', // Н draft
  'fe.draft.stale.body': 'Осы телефонда «{name}» шекарасының жобасы сақталған: {points}, {when}. Содан кейін серверде шекара өзгертілген. Жобаны жалғастырсаңыз, сақтау кезінде екі шекараны көріп, біреуін таңдайсыз.', // Н draft
  'fe.draft.drop': 'Жобаны жою', // Н draft
  'fe.draft.keep': 'Жалғастыру', // Н draft
  'fe.draft.server': 'Серверден шекараны ашу', // Н draft
  'fe.draft.keepStale': 'Жобаны жалғастыру', // Н draft
  'fe.draft.pts': 'нүкте: {n}', // Н draft
  'fe.draft.failed': 'Жобаны осы телефонда сақтау мүмкін болмады', // Н draft
  'fe.rv.title': 'Тексеру', // Н draft
  'fe.rv.name': 'Қораның атауы', // Н draft
  'fe.rv.nameReq': 'Қораның атауын енгізіңіз', // Н draft
  'fe.rv.pen': 'Қора', // Н draft
  'fe.rv.animals.l': 'Жануарлар', // Н draft
  'fe.rv.legend.new': { one: 'Сіздің шекараңыз, {n} нүкте, сақталмаған', few: 'Сіздің шекараңыз, {n} нүкте, сақталмаған', many: 'Сіздің шекараңыз, {n} нүкте, сақталмаған', other: 'Сіздің шекараңыз, {n} нүкте, сақталмаған' }, // Н draft
  'fe.rv.note.empty': 'Шекара бірден сақталады. Қорада әзірге жануар жоқ, сондықтан қарғыбауларға беретін ештеңе жоқ.', // Н draft
  'fe.rv.note.herd': 'Шекара бірден сақталады. Әр қарғыбау оны байланысқа шыққанда алады; оған дейін онда бұрынғы шекара тұрады.', // Н draft
  'fe.rv.legend.old': 'Қазір серверде', // Н draft
  'fe.rv.outside.one': 'Жаңа шекарадан тыс {name} қалады (орны {when} алынды). Сақтағаннан кейін «Шекарадан шықты» ескертуі келеді.', // Н draft
  'fe.rv.outside.many': 'Жаңа шекарадан тыс қалады: {names}. Сақтағаннан кейін «Шекарадан шықты» ескертулері келеді.', // Н draft
  'fe.rv.outside.more': 'және тағы {n}', // Н draft
  'fe.rv.overlap': '«{name}» қорасымен қиылысады.', // Н draft
  'fe.rv.save': 'Шекараны сақтау', // Н draft
  'fe.rv.saving': 'Сақталуда…', // Н draft
  'fe.saved': 'Шекара серверде сақталды', // Н draft
  'fe.err.network': 'Сақталмады: сервермен байланыс жоқ. Жоба осы телефонда қалды.', // Н draft
  'fe.err.noreply': 'Сервер жауап бермеді. Шекараның сақталғаны белгісіз. Қайталаңыз: екінші ұқсас қора пайда болмайды.', // Н draft
  'fe.err.invalid': 'Сервер шекараны қабылдамады.', // Н draft
  'fe.err.gone': 'Бұл қора жойылған. Жоба телефонда қалды: оны жаңа қора ретінде сақтауға болады.', // Н draft
  'fe.err.gone.act': 'Жаңа ретінде сақтау', // Н draft
  'fe.err.reused': 'Сақтау мүмкін болмады. Қайталаңыз.', // Н draft
  'fe.err.other': 'Шекараны сақтау мүмкін болмады. Қайталаңыз.', // Н draft
  'fe.noRight': 'Шекараны иесі немесе осындай құқығы бар жұмысшы өзгертеді.', // Н draft
  'fe.cf.title': 'Шекара серверде бұрын өзгертілген', // Н draft
  'fe.cf.banner': 'Сіз сызып жатқанда бұл шекара серверде өзгертілді: басқа құрылғыдан немесе фермадағы басқа қатысушы. Сіздікі әлі сақталмаған.', // Н draft
  'fe.cf.server': 'Қазір серверде', // Н draft
  'fe.cf.mine': 'Сіздің жобаңыз', // Н draft
  'fe.cf.choose': 'Қай шекара қалатынын таңдаңыз. Түзетуге ештеңе жоғалтпай оралуға болады.', // Н draft
  'fe.cf.saveMine': 'Сервердегі шекараны меніксімен ауыстыру', // Н draft
  'fe.cf.keepServer': 'Серверден шекараны қалдыру', // Н draft
  'fe.cf.back': 'Түзетуге оралу', // Н draft
  'fe.edit': 'Шекараны өзгерту', // Н draft
  'fe.addPen': 'Қора қосу', // Н draft
  'fe.del': 'Қораны жою', // Н draft
  'fe.del.t': '«{name}» қорасын жою керек пе?', // Н draft
  'fe.del.body': 'Жануарлар фермада қалады, бірақ қорасыз. Мұны болдырмау мүмкін емес.', // Н draft
  'fe.del.fail': 'Қораны жою мүмкін болмады.', // Н draft
  'fe.del.done': 'Қора жойылды', // Н draft
  'fe.loading': 'Шекара жүктелуде…', // Н draft
  'fe.loadFail': 'Шекараны жүктеу мүмкін болмады.', // Н draft
  'push.title': 'Шұғыл хабарландырулар', // Н draft
  'push.section': 'Шұғыл хабарландырулар', // Н draft
  'push.channelName': 'Шекарадан шығу', // Н draft
  'push.on.word': 'Осы телефонда қосулы', // Н draft
  'push.on.sub': 'Тек шекарадан шығу туралы, «{farm}» шаруашылығы бойынша.', // Н draft
  'push.off.word': 'Өшірулі', // Н draft
  'push.off.sub': 'Жануар шекарадан шықса, телефон хабарламайды.', // Н draft
  'push.denied.word': 'Android баптауларында тыйым салынған', // Н draft
  'push.channel.word': '«{name}» арнасы өшірулі', // Н draft
  'push.nogoogle.word': 'Бұл телефонда жұмыс істемейді', // Н draft
  'push.nogoogle.sub': 'Телефонда хабарландыру келетін Google Play қызметтері жоқ.', // Н draft
  'push.unavail.word': 'Қолжетімсіз', // Н draft
  'push.unavail.sub': 'Телефон әзірге шұғыл хабарландыруларды жібермейді.', // Н draft
  'push.failed.word': 'Қосылмаған', // Н draft
  'push.failed.sub': 'Бұл телефонды хабарландыруларға қосу мүмкін болмады.', // Н draft
  'push.checking': 'Хабарландыруларды тексеріп жатырмыз…', // Н draft
  'push.act.enable': 'Қосу', // Н draft
  'push.act.settings': 'Android баптауларын ашу', // Н draft
  'push.late.title': 'Хабарландырулар кешігіп келсе', // Н draft
  'push.late.body': 'Кейбір телефондар (Xiaomi, Redmi, POCO, Samsung, Tecno, Infinix) қолданбаларды фонда тоқтатады, сондықтан шұғыл хабарландыру кеш келеді. Қолданба баптауларынан «Автозапуск» табып, оған рұқсат беріңіз, ал батарея үшін «Шектеусіз» таңдаңыз. Тармақ атаулары үлгіге байланысты.', // Н draft
  'push.late.open': 'Қолданба баптауларын ашу', // Н draft
  'push.act.channel': 'Арна баптауларын ашу', // Н draft
  'push.line.on': 'Шекарадан шығу туралы шұғыл хабарландырулар осы телефонда қосулы.', // Н draft
  'push.line.off': 'Шұғыл хабарландырулар өшірулі. «Ескертулер» бөліміне өзіңіз кіріңіз.', // Н draft
  'push.line.nogoogle': 'Телефонда Google Play қызметтері жоқ, шұғыл хабарландырулар жұмыс істемейді. «Ескертулер» бөліміне өзіңіз кіріңіз.', // Н draft
  'push.ban.denied': 'Хабарландыруларға Android баптауларында тыйым салынған. «Ескертулер» бөліміне өзіңіз кіріңіз.', // Н draft
  'push.ban.channel': '«{name}» арнасы Android баптауларында өшірулі. «Ескертулер» бөліміне өзіңіз кіріңіз.', // Н draft
  'push.ban.unavail': 'Шұғыл хабарландырулар әзірге келмейді', // Н draft
  'push.ban.failed': 'Телефонды шұғыл хабарландыруларға қосу мүмкін болмады. «Ескертулер» бөліміне өзіңіз кіріңіз.', // Н draft
  'push.ex.lead': 'Жануар шекарадан шықса, қосымша жабық болса да бірден біліңіз.', // Н draft
  'push.ex.sample.cap': 'Ол былай көрінеді', // Н draft
  'push.ex.sample.a11y': 'Хабарландыру үлгісі', // Н draft
  'push.sample.title': 'Qamqor: шұғыл хабарландыру', // Н draft
  'push.sample.body': 'Жануар қора шекарасынан шығып кеткен болуы мүмкін. Қосымшаны ашыңыз.', // Н draft
  'push.ex.f1': 'Тек шекарадан шығу туралы. Хабарландыруда жануардың аты жоқ: оны қосымша көрсетеді.', // Н draft
  'push.ex.f2': 'Тек қосымшада таңдалған шаруашылық бойынша. Қазір бұл «{farm}».', // Н draft
  'push.ex.f3': 'Телефонға интернет керек. Оқиғадан кейін бір минуттан артық желіде болмаса, хабарландыру келмейді. Оқиға «Ескертулерде» қалады.', // Н draft
  'push.ex.enable': 'Хабарландыруларды қосу', // Н draft
  'push.ex.later': 'Қазір емес', // Н draft
  'push.open.t': 'Басқа шаруашылықтың хабарламасы', // Н draft
  'push.open.body': 'Хабарландыру «{farm}» шаруашылығы бойынша келді. Қазір «{current}» ашық.', // Н draft
  'push.open.stay': 'Қалу', // Н draft
  'push.open.go': 'Өтіп, ашу', // Н draft
  'push.login': 'Хабарландырудағы оқиғаны ашу үшін кіріңіз.', // Н draft
  'push.nf.t': 'Оқиға табылмады', // Н draft
  'push.nf.body': 'Ол бұл аккаунттың қолжетімділігі жоқ шаруашылыққа жатады немесе оның енді жоқ.', // Н draft
  'push.nf.journal': 'Ескертулерді ашу', // Н draft
  'push.err.t': 'Оқиға жүктелмеді', // Н draft
  'push.err.body': 'Серверге байланыс жоқ. «Ескертулерде» осы телефонда сақталған деректер көрсетілген.', // Н draft
  'push.loading': 'Оқиғаны ашып жатырмыз…', // Н draft
  'motion.still': 'Тұр (бағалау)', // Н draft
  'motion.moving': 'Қозғалыста: {dir} · {speed} (бағалау)', // Н draft
  'motion.unknown': 'Қозғалыс белгісіз', // Н draft
  'motion.a11y': 'Соңғы екі нүкте бойынша бағалау', // Н draft
  'motion.speed': '~{n} км/сағ', // Н draft
  'motion.speedLow': '1 км/сағ-тан аз', // Н draft
  'motion.dir.N': 'солтүстікке', // Н draft
  'motion.dir.NE': 'солтүстік-шығысқа', // Н draft
  'motion.dir.E': 'шығысқа', // Н draft
  'motion.dir.SE': 'оңтүстік-шығысқа', // Н draft
  'motion.dir.S': 'оңтүстікке', // Н draft
  'motion.dir.SW': 'оңтүстік-батысқа', // Н draft
  'motion.dir.W': 'батысқа', // Н draft
  'motion.dir.NW': 'солтүстік-батысқа', // Н draft
  'offline.section': 'Телефондағы карта', // Н draft
  'offline.title': 'Интернетсіз карта', // Н draft
  'offline.lead': 'Ферма аймағын телефонға сақтаңыз, карта байланыссыз ашылады. 50 МБ-қа дейін.', // Н draft
  'offline.unavailable': 'Бұл терезеде интернетсіз карта қолжетімсіз. Ол Android қосымшасында жұмыс істейді.', // Н draft
  'offline.loading': 'Жүктелуде…', // Н draft
  'offline.noArea': 'Ферма аймағын анықтауға дерек жоқ: кемінде бір қора немесе орны бар жануар керек.', // Н draft
  'offline.fits': 'Ферма аймағы бір жүктеуге сыяды.', // Н draft
  'offline.tooBig': 'Ферма аймағы бір жүктеуге тым үлкен.', // Н draft
  'offline.sizeNote': 'Аймақ {mb}\u00A0МБ-тан асса, жүктеу тоқтайды да, аймақ сақталмайды.', // Н draft
  'offline.del.t': 'Аймақты жою керек пе?', // Н draft
  'offline.del.body': 'Карта байланыссыз ашылмайтын болады.', // Н draft
  'offline.start': 'Ферма аймағын сақтау', // Н draft
  'offline.update': 'Аймақты жаңарту', // Н draft
  'offline.updateNote': 'Жаңасы жүктелгенше сақталған аймақ жұмыс істей береді. Ескісі содан кейін ғана жойылады.', // Н draft
  'offline.noPolicy': 'Картаны жүктеу бұл телефонда әзірге қолжетімсіз.', // Н draft
  'offline.attribution': 'Карта деректері: OpenFreeMap, OpenMapTiles, OpenStreetMap.', // Н draft
  'offline.pause': 'Кідірту', // Н draft
  'offline.delete': 'Жою', // Н draft
  'offline.mb': '{n} МБ', // Н draft
  'offline.progress': 'Жүктелді {pct}% · тақта: {tiles}', // Н draft
  'offline.areaDefault': 'Ферма аймағы', // Н draft
  'offline.state.downloading': 'Жүктелуде', // Н draft
  'offline.state.paused': 'Кідіртілген', // Н draft
  'offline.state.ready': 'Дайын', // Н draft
  'offline.state.failed': 'Жүктелмеді', // Н draft
  'offline.state.tooLarge': 'Тым үлкен', // Н draft
  'offline.err.tooLarge': 'Аймақ тым үлкен болып шықты: бір жүктеу {mb} МБ-тан аспайды. Жүктеу тоқтатылды, аймақ жойылды.', // Н draft
  'offline.err.failed': 'Аймақты жүктеу мүмкін болмады. Байланысты тексеріп, қайта көріңіз.', // Н draft
  'offline.err.list': 'Сақталған аймақтарды оқу мүмкін болмады.', // Н draft
};
