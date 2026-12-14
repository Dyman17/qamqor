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
};
