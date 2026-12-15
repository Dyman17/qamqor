// Regenerates docs/frontend/qa/kk-app-pending.md from src/i18n/{ru,kk}.ts. Run: node scripts/kk-pending.mjs
// The confidence letter and the source of each kk string are the trailing comment of its line in kk.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ru } from '../src/i18n/ru.ts';
import { kk } from '../src/i18n/kk.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const kkSrc = fs.readFileSync(path.join(here, '../src/i18n/kk.ts'), 'utf8');
const meta = {};
for (const line of kkSrc.split('\n')) {
  const m = line.match(/^\s*'([^']+)':.*\/\/ ([ВСН]) (\w+)\s*$/);
  if (m) meta[m[1]] = { conf: m[2], src: m[3] };
}

const SCREEN = [
  [/^(lang|common|format|ago|err)\./, 'общее (языки, ошибки, время)'],
  [/^nav\./, 'нижняя навигация'],
  [/^demo\./, 'баннер демо'],
  [/^role\./, 'роли'],
  [/^login\./, 'вход / регистрация'],
  [/^farm\./, 'выбор фермы'],
  [/^settings\./, 'настройки'],
  [/^mode\./, 'настройки: режим данных и демо'],
  [/^map\./, 'карта'],
  [/^herd\./, 'стадо'],
  [/^status\.|^conn\./, 'статусы (стадо, профиль, ошейники)'],
  [/^animal\./, 'профиль животного'],
  [/^add\./, 'добавить животное'],
  [/^species\./, 'добавить животное: вид'],
  [/^alerts\./, 'оповещения'],
  [/^alertType\./, 'оповещения: типы'],
  [/^collars\./, 'ошейники и базы'],
  [/^steer\./, 'перегон'],
  [/^offline\./, 'карта без интернета'],
  [/^motion\./, 'движение животного'],
];
const screenOf = (k) => SCREEN.find(([re]) => re.test(k))?.[1] ?? '?';
const cell = (v) => String(typeof v === 'string' ? v : Object.entries(v).map(([c, s]) => `${c}: ${s}`).join(' / ')).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const LABEL = { В: 'В (высокая)', С: 'С (средняя)', Н: 'Н (низкая)' };

const keys = Object.keys(ru);
const missingMeta = keys.filter((k) => !meta[k]);
if (missingMeta.length) throw new Error('kk.ts lines without a confidence comment: ' + missingMeta.join(', '));
const count = { В: 0, С: 0, Н: 0 };
for (const k of keys) count[meta[k].conf]++;
const bySrc = {};
for (const k of keys) bySrc[meta[k].src] = (bySrc[meta[k].src] ?? 0) + 1;

const order = { Н: 0, С: 1, В: 2 };
const rows = [...keys].sort((a, b) => order[meta[a].conf] - order[meta[b].conf] || keys.indexOf(a) - keys.indexOf(b));

const out = [];
out.push('Status: draft');
out.push('');
out.push('# Qamqor app: казахские строки, ожидающие проверки носителем');
out.push('');
out.push(`Состояние: ${new Date().toISOString().slice(0, 10)}. Файл создаётся скриптом \`app/scripts/kk-pending.mjs\` из \`app/src/i18n/kk.ts\`; вручную не править.`);
out.push('');
out.push('**Ни одна строка ниже не проверена носителем языка.** Автор не носитель. Источники: `glossary` = `docs/frontend/kk-glossary.md`; `site` = `site/src/locales/kk.ts` (сам помечен как машинный черновик; в нём часть строк с пометкой «kk: проверить»); `draft` = написано для приложения. Уверенность: В высокая (общеупотребимое слово или термин из глоссария), С средняя, Н низкая (проверить в первую очередь).');
out.push('');
out.push(`Всего строк: ${keys.length}. Уверенность: В ${count['В']}, С ${count['С']}, Н ${count['Н']}. По источникам: ${Object.entries(bySrc).map(([s, n]) => `${s} ${n}`).join(', ')}.`);
out.push('');
out.push('Источник existing = черновик, который уже был в приложении (HerdScreen).');
out.push('');
out.push('Решения по терминам, где глоссарий и сайт расходятся (нужен выбор носителя):');
out.push('');
out.push('- Нижняя навигация приложения: «Табын», «Ескертулер» (глоссарий, A), «Қарғыбаулар» (сайт). Сайт в кабинете использует «Малдар тізімі», «Хабарламалар», «Параметрлер»; для узкой нижней панели выбраны короткие формы.');
out.push('- «Ошейник» = «қарғыбау» (как на сайте; слово не решено, альтернатива «мойынбау»).');
out.push('- «Загон» = «қора», «граница» = «шекара», «зона» = «аймақ» (как на сайте).');
out.push('- «Бирка» = «сырға» (по просьбе владельца; на сайте «бирка»); «перегон» = «ауыстыру» (как в глоссарии), режим MANUAL = «Пилоттық (қолмен)».');
out.push('- Формулировки, заданные владельцем (раздел 11 задачи): сверены с подставляемыми значениями. {when} везде дата-время («14 там., 16:30», у фермы с неизвестным поясом добавляется «(құрылғы уақыты)»), {confirmed}/{total}, {heard}, {n} числа. К фразам `headline.gatewayNamed`, `headline.since`, `headline.confirmed` добавлена точка в конце: их строки склеиваются в одно предложение. `headline.since` в русском значит «данные устарели с», время берётся как самое раннее из причин (последний сигнал, heartbeat базы, создание критичного оповещения), поэтому «Соңғы деректер алынған уақыт» (время последнего полученного данного) не всегда точно; проверить носителю и владельцу.');
out.push('');
out.push('| ключ | ru | kk (черновик) | экран | уверенность | источник |');
out.push('|---|---|---|---|---|---|');
for (const k of rows) out.push(`| \`${k}\` | ${cell(ru[k])} | ${cell(kk[k])} | ${screenOf(k)} | ${LABEL[meta[k].conf]} | ${meta[k].src} |`);
out.push('');
const target = path.join(here, '../../docs/frontend/qa/kk-app-pending.md');
fs.writeFileSync(target, out.join('\n'), 'utf8');
console.log(`wrote ${target}: ${keys.length} strings (В ${count['В']}, С ${count['С']}, Н ${count['Н']})`);
