import {matchScore, combineMatchAndFrecency, toPinyinForms} from '../lib/pinyin.js';
import {evaluateMath, evaluateConversion} from '../lib/math.js';

function assert(cond, msg) {
    if (!cond)
        throw new Error(`ASSERTION FAILED: ${msg}`);
}

// 1. Expanded vocabulary & polyphones
assert(matchScore('shense', '深色主题') >= 68, 'covers 深色');
assert(matchScore('yinle', '网易云音乐') >= 55, 'polyphone 乐 -> le');
assert(matchScore('yinyue', '网易云音乐') >= 55, 'polyphone 乐 -> yue');
assert(matchScore('yl', '音乐') >= 68, 'polyphone initials yl for 音乐');
assert(matchScore('yy', '音乐') >= 68, 'polyphone initials yy for 音乐');
assert(matchScore('zhongyao', '重要事项') >= 68, 'polyphone 重 -> zhong');
assert(matchScore('chongxin', '重新启动') >= 68, 'polyphone 重 -> chong in 重新启动');
assert(matchScore('chongqi', '重启系统') >= 68, 'polyphone 重 -> chong in 重启系统');
assert(matchScore('yinhang', '银行卡') >= 68, 'polyphone 行 -> hang');
assert(matchScore('yunxing', '运行命令') >= 68, 'polyphone 行 -> xing');
assert(matchScore('tiaozheng', '调整亮度') >= 68, 'covers 调整 (tiao)');
assert(matchScore('diaodu', '任务调度') >= 55, 'polyphone 调 -> diao');
assert(matchScore('kugou', '酷狗音乐') >= 68, 'covers 酷狗');
assert(matchScore('zhifubao', '支付宝') >= 68, 'covers 支付宝');
assert(matchScore('obs', '项目总结 - Obsidian') >= 55, 'mixed Chinese + English');

// 2. Unmapped non-ASCII separator
assert(matchScore('bj', '笔🚀记') === 0, 'unmapped emoji must break contiguous initials');
const forms = toPinyinForms('音乐');
assert(Array.isArray(forms.fullList) && forms.fullList.includes('yinle') && forms.fullList.includes('yinyue'), 'toPinyinForms returns polyphone branches');

// 3. Frecency inversion guard
const fuzzyBase = matchScore('ri', 'Terminal', true);
const pinyinPrefix = matchScore('ri', '日历', true);
assert(fuzzyBase > 0 && fuzzyBase < 50, `expected fuzzyBase in (0,50), got ${fuzzyBase}`);
assert(
    combineMatchAndFrecency(fuzzyBase, 40) < combineMatchAndFrecency(pinyinPrefix, 0),
    `fuzzy+frecency (${combineMatchAndFrecency(fuzzyBase, 40)}) must stay below pinyin prefix (${pinyinPrefix})`,
);
assert(combineMatchAndFrecency(0, 40) === 0, 'zero match gets zero total score');

// 4. Math vs Date interception
assert(evaluateMath('2026-12-07') === null, 'ISO date must not hijack search');
assert(evaluateMath('2026/12/07') === null, 'slash date must not hijack search');
assert(evaluateMath('2026.12.07') === null, 'dot date must not hijack search');
assert(evaluateMath('2026-05') === null, 'YYYY-0M must not hijack search');
assert(evaluateMath('2026-10') === null, '2026-10 must not hijack search');
assert(evaluateMath('2026-11') === null, '2026-11 must not hijack search');
assert(evaluateMath('2026-12') === null, '2026-12 must not hijack search');
assert(evaluateMath('05-01') === null, '0M-0D must not hijack search');
assert(evaluateMath('12-07') === null, '12-07 must not hijack search');
assert(evaluateMath('10-01') === null, '10-01 must not hijack search');
assert(evaluateMath('= 2026-12-07') === '2007', 'explicit = forces math evaluation');
assert(evaluateMath('= 2026-12') === '2014', 'explicit = forces YYYY-MM math evaluation');
assert(evaluateMath('100-25') === '75', 'compact subtraction still works');
assert(evaluateMath('10-3') === '7', 'compact single-digit subtraction still works');
assert(evaluateMath('12/4') === '3', 'compact division still works');
assert(evaluateMath('-25 + 100') === '75', 'leading negative still works');

// 5. Prefix currency conversion & extra unit aliases
const usd = evaluateConversion('$100 to cny', {USD: 1, CNY: 7.1});
assert(usd && usd.formatted === '710.00' && usd.isCurrency, '$100 to cny');
const rmb = evaluateConversion('¥ 710 in usd', {USD: 1, CNY: 7.1});
assert(rmb && rmb.formatted === '100.00', '¥ 710 in usd');
const eur = evaluateConversion('€50 -> rmb', {USD: 1, EUR: 0.5, CNY: 7.0});
assert(eur && eur.formatted === '700.00', '€50 -> rmb');
const gbp = evaluateConversion('£20 转 人民币', {USD: 1, GBP: 0.8, CNY: 7.2});
assert(gbp && gbp.formatted === '180.00', '£20 转 人民币');
const mg = evaluateConversion('500 毫克 转 g');
assert(mg && mg.formatted === '0.5', '500 毫克 转 g');

console.log('test_pinyin_and_math PASSED');
