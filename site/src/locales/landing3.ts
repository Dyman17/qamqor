import { def } from './def';

// Texts that the v5 landing adds (system-site.md 2.5). Owner decision pending; kk and en are drafts.
export const landing3 = def({
  ru: {
    'l.why.sentence': 'Животное уходит от стада, пропажу трудно заметить вовремя, на больших пастбищах пастух не видит каждое животное, а выход на трассу опасен для людей.',
    'l.ok.title': 'Что уже работает и что ещё проверяется',
    'l.ok.works': 'Уже работает',
    'l.ok.checking': 'Ещё проверяется',
    'l.col.all': 'Все характеристики',
    'l.demo.pause': 'Пауза',
    'l.demo.replay': 'Показать сценарий ещё раз',
    'l.col.open3d': 'Открыть 3D-модель',
    'l.col.close3d': 'Вернуться к изображению',
    'l.col.drag3d': 'Потяните модель, чтобы повернуть, или используйте стрелки на клавиатуре.',
    'l.col.model3d': '3D-модель ошейника',
    'l.plat.demo': 'Кабинет на демонстрационных данных.',
    'l.plat.alt': 'Кабинет Qamqor: карта фермы, загон и животные',
    'l.demo.pen': 'Загон Степной',
  },
  en: {
    'l.why.sentence': 'An animal strays from the herd, a loss is hard to notice in time, on large pastures a herder cannot see every animal, and an animal reaching the road is dangerous for people.',
    'l.ok.title': 'What already works and what is still being checked',
    'l.ok.works': 'Already works',
    'l.ok.checking': 'Still being checked',
    'l.col.all': 'All specifications',
    'l.demo.pause': 'Pause',
    'l.demo.replay': 'Show the scenario again',
    'l.col.open3d': 'Open the 3D model',
    'l.col.close3d': 'Back to the picture',
    'l.col.drag3d': 'Drag the model to turn it, or use the arrow keys.',
    'l.col.model3d': '3D model of the collar',
    'l.plat.demo': 'The cabinet shows demonstration data.',
    'l.plat.alt': 'Qamqor cabinet: the farm map, a pen and animals',
    'l.demo.pen': 'Steppe pen',
  },
});

export const kkLanding3: Record<keyof typeof landing3.ru, string> = {
  'l.why.sentence': 'Мал табыннан бөлініп кетеді, жоғалғанын уақытында байқау қиын, үлкен жайылымда бақташы әр малды көре алмайды, ал малдың трассаға шығуы адамдарға қауіпті.',
  'l.ok.title': 'Қазір не жұмыс істейді және не әлі тексеріліп жатыр',
  'l.ok.works': 'Қазір жұмыс істейді',
  'l.ok.checking': 'Әлі тексеріліп жатыр',
  'l.col.all': 'Барлық сипаттамалар',
  'l.demo.pause': 'Кідірту',
  'l.demo.replay': 'Сценарийді қайта көрсету',
  'l.col.open3d': '3D-модельді ашу',
  'l.col.close3d': 'Суретке оралу',
  'l.col.drag3d': 'Бұру үшін модельді сүйреңіз немесе пернетақтадағы көрсеткілерді қолданыңыз.',
  'l.col.model3d': 'Қарғыбаудың 3D-моделі',
  'l.plat.demo': 'Кабинет демонстрациялық деректерде.',
  'l.plat.alt': 'Qamqor кабинеті: ферма картасы, қора және жануарлар',
  'l.demo.pen': 'Далалық қора',
};
