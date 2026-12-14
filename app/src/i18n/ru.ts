// Russian dictionary: the source of truth for keys and {parameters} (see types.ts). Plural keys hold one string per category.
// Add a key here first, then to kk.ts: tsc fails on any difference.
import type { PluralForms } from './types';

export const ru = {
  // --- common
  'lang.label': 'Язык',
  'common.back': 'Назад',
  'common.cancel': 'Отмена',
  'common.retry': 'Повторить',

  // --- formats
  'format.months': 'янв.|февр.|мар.|апр.|мая|июн.|июл.|авг.|сент.|окт.|нояб.|дек.',
  'ago.none': 'нет данных',
  'ago.now': 'только что',
  'ago.min': '{n} мин назад',
  'ago.h': '{n} ч назад',
  'ago.d': '{n} дн назад',

  // --- errors by server code (an unknown code gets err.generic, never the server's own text)
  'err.UNAUTHENTICATED': 'Неверный email или пароль, либо сессия истекла',
  'err.FORBIDDEN_ROLE': 'Недостаточно прав для этого действия',
  'err.FORBIDDEN_FARM': 'Нет доступа к этой ферме',
  'err.NOT_FOUND': 'Не найдено',
  'err.CONFLICT': 'Конфликт: такая запись уже существует',
  'err.RATE_LIMITED': 'Слишком много запросов, попробуйте позже',
  'err.VALIDATION': 'Проверьте введённые данные',
  'err.network': 'Нет связи с сервером. Проверьте интернет и повторите.',
  'err.generic': 'Не удалось выполнить действие. Повторите позже.',

  // --- navigation
  'nav.map': 'Карта',
  'nav.herd': 'Стадо',
  'nav.alerts': 'Оповещения',
  'nav.collars': 'Ошейники',
  'demo.banner.AUTO': 'Демо: автоматическая симуляция. Данные не настоящие.',
  'demo.banner.MANUAL': 'Демо: пилотный режим. Данные не настоящие.',

  // --- roles
  'role.OWNER': 'Владелец',
  'role.WORKER': 'Работник',

  // --- login / register
  'login.subtitle': 'Умный спутниковый выпас скота',
  'login.name': 'Имя',
  'login.farmName': 'Название фермы (необязательно)',
  'login.farmName.a11y': 'Название фермы',
  'login.email': 'Email',
  'login.password': 'Пароль',
  'login.submit': 'Войти',
  'login.register': 'Создать аккаунт',
  'login.toRegister': 'Нет аккаунта? Зарегистрироваться',
  'login.toLogin': 'Уже есть аккаунт? Войти',
  'login.err.credentials': 'Введите email и пароль',
  'login.err.name': 'Введите имя',
  'login.err.passwordShort': 'Пароль не короче 8 символов',

  // --- settings
  'settings.title': 'Настройки',
  'settings.farm': 'Ферма',
  'settings.role': 'Ваша роль: {role}',
  'settings.account': 'Аккаунт',
  'settings.access': 'Доступ',
  'settings.workerEdit': 'Работник может изменять границы',
  'settings.ownerOnly': 'Менять может только владелец.',
  'settings.changeFarm': 'Сменить ферму',
  'settings.logout': 'Выйти из аккаунта',

  // --- shared states and statuses
  'demo.badge': 'Демо',
  'status.ok': 'В зоне',
  'status.danger': 'Вне зоны',
  'status.warning': 'Внимание',
  'status.offline': 'Нет связи',
  'status.unknown': 'Состояние неизвестно',
  'conn.ONLINE': 'Онлайн',
  'conn.OFFLINE': 'Нет связи',
  'conn.UNASSIGNED': 'Не привязан',
  'conn.unknown': 'Состояние неизвестно',

  // --- farm select
  'farm.title': 'Выберите ферму',
  'farm.empty': 'У вас нет доступа ни к одной ферме.',
} as const satisfies Record<string, string | PluralForms>;
