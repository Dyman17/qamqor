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
  'common.retry': 'Қайталау', // В glossary

  // --- formats
  'format.months': 'қаң.|ақп.|нау.|сәу.|мам.|мау.|шіл.|там.|қыр.|қаз.|қар.|жел.', // С draft
  'ago.none': 'дерек жоқ', // С site
  'ago.now': 'дәл қазір', // С draft
  'ago.min': '{n} мин бұрын', // С draft
  'ago.h': '{n} сағ бұрын', // С draft
  'ago.d': '{n} күн бұрын', // С draft

  // --- errors by server code
  'err.UNAUTHENTICATED': 'Email немесе құпиясөз қате, не болмаса сессия мерзімі өтті', // С draft
  'err.FORBIDDEN_ROLE': 'Бұл әрекет үшін құқық жеткіліксіз', // С draft
  'err.FORBIDDEN_FARM': 'Бұл фермаға қолжетімділік жоқ', // С draft
  'err.NOT_FOUND': 'Табылмады', // В draft
  'err.CONFLICT': 'Қайшылық: мұндай жазба бұрыннан бар', // С draft
  'err.RATE_LIMITED': 'Сұраныс тым көп, кейінірек қайталаңыз', // С draft
  'err.VALIDATION': 'Енгізілген деректерді тексеріңіз', // С draft
  'err.network': 'Серверге қосылу жоқ. Интернетті тексеріп, қайталаңыз.', // С draft
  'err.generic': 'Әрекет орындалмады. Кейінірек қайталаңыз.', // С site

  // --- navigation
  'nav.map': 'Карта', // В glossary
  'nav.herd': 'Табын', // В glossary
  'nav.alerts': 'Ескертулер', // С glossary
  'nav.collars': 'Қарғыбаулар', // Н site
  'demo.banner.AUTO': 'Демо: автоматты симуляция. Деректер нақты емес.', // С draft
  'demo.banner.MANUAL': 'Демо: пилоттық режим. Деректер нақты емес.', // С draft

  // --- roles
  'role.OWNER': 'Ферма иесі', // С site
  'role.WORKER': 'Жұмысшы', // С site

  // --- login / register
  'login.subtitle': 'Спутник арқылы малды ақылды жаю', // Н draft
  'login.name': 'Атыңыз', // С site
  'login.farmName': 'Ферма атауы (міндетті емес)', // С site
  'login.farmName.a11y': 'Ферма атауы', // С site
  'login.email': 'Email', // В site
  'login.password': 'Құпиясөз', // С site
  'login.submit': 'Кіру', // В site
  'login.register': 'Аккаунт құру', // С draft
  'login.toRegister': 'Аккаунтыңыз жоқ па? Тіркелу', // С draft
  'login.toLogin': 'Аккаунтыңыз бар ма? Кіру', // С site
  'login.err.credentials': 'Email мен құпиясөзді енгізіңіз', // С draft
  'login.err.name': 'Атыңызды көрсетіңіз', // С site
  'login.err.passwordShort': 'Құпиясөз кемінде 8 таңбадан тұруы керек', // С draft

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

  // --- shared states and statuses
  'demo.badge': 'Демо', // В site
  'status.ok': 'Аймақта', // В glossary
  'status.danger': 'Аймақтан тыс', // В glossary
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
  'pen.none': 'Шекарасыз', // С site
  'species.CATTLE': 'Сиыр', // В glossary
  'species.HORSE': 'Жылқы', // В glossary
  'species.CAMEL': 'Түйе', // В glossary
  'species.SHEEP': 'Қой', // В glossary
  'species.GOAT': 'Ешкі', // В glossary

  // --- positions headline
  'headline.outside': 'Қорадан тыс: {n}', // С draft
  'headline.unknown': 'Малдың орны белгісіз немесе ескірген.', // С draft
  'headline.gatewayNamed': '«{name}» станциясы {when} бастап байланыста жоқ.', // Н draft
  'headline.gateway': 'Станция байланыста жоқ.', // С draft
  'headline.stale': 'Қарғыбаулардан жаңа деректер жоқ: {n}.', // С draft
  'headline.critical': 'Белсенді сыни ескерту бар.', // Н draft
  'headline.since': 'Деректер {when} бастап ескірген.', // С draft
  'headline.confirmed': 'Орнында расталды: {total} ішінен {confirmed}.', // С draft
  'headline.noCollar': 'Қарғыбаусыз: {n}.', // С draft
  'headline.noPen': 'Қорасыз: {n}.', // С draft

  // --- herd
  'herd.title': 'Табын ({n})', // В glossary
  'herd.select': 'Таңдау', // С draft
  'herd.add': '+ Жануар', // С glossary
  'herd.search.placeholder': 'Лақап аты немесе бирка...', // С site
  'herd.search.a11y': 'Жануарды іздеу', // С site
  'herd.chip.all': 'Барлығы', // В site
  'herd.rowSub': 'Бирка {tag} · {pen}', // С site
  'herd.selected': 'Таңдалды: {n}', // С draft
  'herd.steer': 'Ауыстыру', // С glossary
  'herd.empty.emptyHerd': 'Табында мал жоқ', // С existing
  'herd.empty.noSearchMatches': 'Іздеу бойынша мал табылмады', // С existing
  'herd.empty.noStatusMatches': 'Таңдалған күйдегі мал жоқ', // С existing
  'herd.clearFilters': 'Сүзгілерді тазалау', // С existing

  // --- map
  'map.changeFarm': 'Ферманы ауыстыру', // С draft
  'map.farmDefault': 'Ферма', // В site
  'map.demoName': '{name} (демо)', // В site
  'map.markerDrag': '{name}, жылжыту үшін сүйреңіз', // С draft
  'map.empty': 'Координаталары бар қоралар мен жануарлар жоқ', // С draft
  'map.hint.selected': 'Таңдалды: {name}. Қою үшін картаға тиіңіз немесе сүйреңіз', // Н draft
  'map.hint.drag': 'Жануарды сүйреңіз', // С draft
  'map.unplaced': 'Картада жоқ (таңдаңыз, сосын картаға тиіңіз)', // Н draft
  'map.tile.out': 'Аймақтан тыс', // В glossary
  'map.tile.noPen': 'Шекарасыз', // С site
  'map.tile.offline': 'Байланыс жоқ', // В glossary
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
  'profile.tag': 'Бирка {tag}', // С site
  'profile.pen': 'Қазіргі қора', // С draft
  'profile.collar': 'Қарғыбау', // Н site
  'profile.coords': 'Координаттар', // С draft
  'profile.pulse': 'Тамыр соғуы', // С site
  'profile.link': 'Байланыс', // В site
  'profile.bpm': '{n} соғу/мин', // С site
  'profile.steer': 'Ауыстыру', // С glossary
  'profile.unbind': 'Қарғыбауды ажырату', // С site
  'profile.bindTitle': 'Қарғыбауды байлау', // С site
  'profile.noFree': 'Бос қарғыбау жоқ. Иесі қарғыбауды «Қарғыбаулар» бөлімінде код арқылы қосады.', // С site
  'profile.bind': 'Байлау', // С site
  'profile.testTitle': 'Қарғыбауды сынау', // С site
  'profile.testHint': 'Сынақ сигналы серверде кезекке қойылады. Қарғыбау оны келесі байланысқа шыққанда алады.', // С site
  'profile.speaker': 'Сол жақ динамик', // С site
  'profile.testSpeaker': 'Динамикті сынау', // С draft
  'profile.buzzer': 'Оң жақ зуммер', // С site
  'profile.testBuzzer': 'Зуммерді сынау', // С draft
  'profile.motor': 'Діріл моторы', // Н draft
  'profile.testVibro': 'Дірілді сынау', // С draft
  'profile.needBind': 'Сынақ сигналын жіберу үшін қарғыбауды байлаңыз.', // С draft
  'profile.queued': 'Команда кезекке қойылды. Қарғыбау оны келесі байланысқа шыққанда орындайды.', // С site
  'profile.bound': 'Қарғыбау байланды', // С site
  'profile.unbound': 'Қарғыбау ажыратылды', // С site

  // --- add animal
  'add.title': 'Жануар қосу', // С glossary
  'add.name': 'Лақап аты', // С site
  'add.tag': 'Бирка нөмірі', // С site
  'add.breed': 'Тұқымы (міндетті емес)', // С site
  'add.breed.a11y': 'Тұқымы', // С site
  'add.species': 'Түрі', // С site
  'add.pen': 'Қора (міндетті емес)', // С site
  'add.save': 'Сақтау', // В glossary
  'add.err.required': 'Лақап атын және бирка нөмірін көрсетіңіз', // С draft
};
