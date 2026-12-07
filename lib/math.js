// Safe recursive-descent math evaluator + unit & currency converter (no eval).

import {_} from './i18n.js';

const CONSTANTS = {
    pi: Math.PI,
    e: Math.E,
};

const FUNCTIONS = {
    sqrt: Math.sqrt,
    abs: Math.abs,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    log: Math.log10,
    ln: Math.log,
    round: Math.round,
    floor: Math.floor,
    ceil: Math.ceil,
};

function tokenize(input) {
    const tokens = [];
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || ch === '.') {
            let num = '';
            let dotCount = 0;
            while (i < input.length && ((input[i] >= '0' && input[i] <= '9') || input[i] === '.')) {
                if (input[i] === '.')
                    dotCount++;
                if (dotCount > 1)
                    return null;
                num += input[i++];
            }
            if (num === '.')
                return null;
            tokens.push({type: 'num', value: Number(num)});
            continue;
        }
        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
            let id = '';
            while (i < input.length && /[a-zA-Z0-9_]/.test(input[i]))
                id += input[i++];
            tokens.push({type: 'id', value: id.toLowerCase()});
            continue;
        }
        if ('+-*/%^()'.includes(ch)) {
            tokens.push({type: 'op', value: ch});
            i++;
            continue;
        }
        return null;
    }
    return tokens;
}

export function formatNumber(value) {
    if (!Number.isFinite(value))
        return null;
    if (Number.isInteger(value))
        return String(value);
    return String(Number(value.toPrecision(10)));
}

export function evaluateMath(raw) {
    const trimmed = raw.trim();
    const explicit = trimmed.startsWith('=');
    const expr = trimmed.replace(/^=\s*/, '');
    if (!expr || expr.length > 120)
        return null;

    // Avoid hijacking unspaced ISO/slash/dot date searches (e.g. 2026-12-07, 2026-12, 12-07, 05-01)
    // while keeping compact arithmetic like 100-25, 10-3, and 12/4 working.
    if (!explicit && !/\s/.test(expr)) {
        if (/^(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])$/.test(expr) ||
            /^(?:19|20)\d{2}[-/.](?:0[1-9]|1[0-2])$/.test(expr) ||
            /^(?:0[1-9]|1[0-2])[-/.](?:0[1-9]|[12]\d|3[01])$/.test(expr))
            return null;
    }

    if (!/[+\-*/%^()]/.test(expr))
        return null;

    const tokens = tokenize(expr);
    if (!tokens || tokens.length === 0)
        return null;

    let pos = 0;
    const peek = () => tokens[pos] ?? null;
    const consume = () => tokens[pos++] ?? null;

    function parseExpr() {
        let left = parseTerm();
        while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
            const op = consume().value;
            const right = parseTerm();
            left = op === '+' ? left + right : left - right;
        }
        return left;
    }

    function parseTerm() {
        let left = parsePower();
        while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
            const op = consume().value;
            const right = parsePower();
            if (op === '*')
                left *= right;
            else if (op === '/')
                left /= right;
            else
                left %= right;
        }
        return left;
    }

    function parsePower() {
        let base = parseUnary();
        if (peek()?.type === 'op' && peek().value === '^') {
            consume();
            const exp = parsePower();
            base = Math.pow(base, exp);
        }
        return base;
    }

    function parseUnary() {
        if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
            const op = consume().value;
            const val = parseUnary();
            return op === '-' ? -val : val;
        }
        return parsePrimary();
    }

    function parsePrimary() {
        const tok = peek();
        if (!tok)
            throw new Error('Unexpected end');

        if (tok.type === 'num') {
            consume();
            return tok.value;
        }

        if (tok.type === 'id') {
            consume();
            if (tok.value in CONSTANTS)
                return CONSTANTS[tok.value];
            if (tok.value in FUNCTIONS) {
                if (peek()?.type !== 'op' || peek().value !== '(')
                    throw new Error('Expected (');
                consume();
                const arg = parseExpr();
                if (peek()?.type !== 'op' || peek().value !== ')')
                    throw new Error('Expected )');
                consume();
                return FUNCTIONS[tok.value](arg);
            }
            throw new Error(`Unknown identifier: ${tok.value}`);
        }

        if (tok.type === 'op' && tok.value === '(') {
            consume();
            const val = parseExpr();
            if (peek()?.type !== 'op' || peek().value !== ')')
                throw new Error('Expected )');
            consume();
            return val;
        }

        throw new Error('Unexpected token');
    }

    try {
        const value = parseExpr();
        if (pos !== tokens.length || !Number.isFinite(value))
            return null;
        return formatNumber(value);
    } catch {
        return null;
    }
}

// --- Unit conversion ---

const UNIT_GROUPS = {
    length: {
        label: () => _('Length Conversion'),
        units: {
            mm: {factor: 0.001, label: 'mm'},
            '毫米': {factor: 0.001, label: 'mm'},
            cm: {factor: 0.01, label: 'cm'},
            '厘米': {factor: 0.01, label: 'cm'},
            m: {factor: 1, label: 'm'},
            meter: {factor: 1, label: 'm'},
            meters: {factor: 1, label: 'm'},
            '米': {factor: 1, label: 'm'},
            km: {factor: 1000, label: 'km'},
            '公里': {factor: 1000, label: 'km'},
            '千米': {factor: 1000, label: 'km'},
            '里': {factor: 500, label: '里'},
            in: {factor: 0.0254, label: 'in'},
            inch: {factor: 0.0254, label: 'in'},
            inches: {factor: 0.0254, label: 'in'},
            '英寸': {factor: 0.0254, label: 'in'},
            ft: {factor: 0.3048, label: 'ft'},
            foot: {factor: 0.3048, label: 'ft'},
            feet: {factor: 0.3048, label: 'ft'},
            '英尺': {factor: 0.3048, label: 'ft'},
            yd: {factor: 0.9144, label: 'yd'},
            yard: {factor: 0.9144, label: 'yd'},
            yards: {factor: 0.9144, label: 'yd'},
            mi: {factor: 1609.344, label: 'mi'},
            mile: {factor: 1609.344, label: 'mi'},
            miles: {factor: 1609.344, label: 'mi'},
            '英里': {factor: 1609.344, label: 'mi'},
        },
    },
    mass: {
        label: () => _('Weight Conversion'),
        units: {
            mg: {factor: 0.000001, label: 'mg'},
            '毫克': {factor: 0.000001, label: 'mg'},
            g: {factor: 0.001, label: 'g'},
            gram: {factor: 0.001, label: 'g'},
            grams: {factor: 0.001, label: 'g'},
            '克': {factor: 0.001, label: 'g'},
            kg: {factor: 1, label: 'kg'},
            '千克': {factor: 1, label: 'kg'},
            '公斤': {factor: 1, label: 'kg'},
            '斤': {factor: 0.5, label: '斤'},
            '两': {factor: 0.05, label: '两'},
            t: {factor: 1000, label: 't'},
            ton: {factor: 1000, label: 't'},
            '吨': {factor: 1000, label: 't'},
            oz: {factor: 0.028349523125, label: 'oz'},
            '盎司': {factor: 0.028349523125, label: 'oz'},
            lb: {factor: 0.45359237, label: 'lb'},
            lbs: {factor: 0.45359237, label: 'lb'},
            pound: {factor: 0.45359237, label: 'lb'},
            pounds: {factor: 0.45359237, label: 'lb'},
            '磅': {factor: 0.45359237, label: 'lb'},
        },
    },
    data: {
        label: () => _('Data Size Conversion'),
        units: {
            b: {factor: 1, label: 'B'},
            byte: {factor: 1, label: 'B'},
            bytes: {factor: 1, label: 'B'},
            kb: {factor: 1024, label: 'KB'},
            kib: {factor: 1024, label: 'KiB'},
            mb: {factor: 1024 ** 2, label: 'MB'},
            mib: {factor: 1024 ** 2, label: 'MiB'},
            gb: {factor: 1024 ** 3, label: 'GB'},
            gib: {factor: 1024 ** 3, label: 'GiB'},
            tb: {factor: 1024 ** 4, label: 'TB'},
            tib: {factor: 1024 ** 4, label: 'TiB'},
            pb: {factor: 1024 ** 5, label: 'PB'},
            pib: {factor: 1024 ** 5, label: 'PiB'},
        },
    },
    time: {
        label: () => _('Time Conversion'),
        units: {
            ms: {factor: 0.001, label: 'ms'},
            s: {factor: 1, label: 's'},
            sec: {factor: 1, label: 's'},
            '秒': {factor: 1, label: 's'},
            min: {factor: 60, label: 'min'},
            mins: {factor: 60, label: 'min'},
            '分': {factor: 60, label: 'min'},
            '分钟': {factor: 60, label: 'min'},
            h: {factor: 3600, label: 'h'},
            hr: {factor: 3600, label: 'h'},
            hour: {factor: 3600, label: 'h'},
            hours: {factor: 3600, label: 'h'},
            '小时': {factor: 3600, label: 'h'},
            d: {factor: 86400, label: 'd'},
            day: {factor: 86400, label: 'd'},
            days: {factor: 86400, label: 'd'},
            '天': {factor: 86400, label: 'd'},
            w: {factor: 604800, label: 'w'},
            week: {factor: 604800, label: 'w'},
            weeks: {factor: 604800, label: 'w'},
            '周': {factor: 604800, label: 'w'},
        },
    },
    speed: {
        label: () => _('Speed Conversion'),
        units: {
            'm/s': {factor: 1, label: 'm/s'},
            'km/h': {factor: 1 / 3.6, label: 'km/h'},
            kph: {factor: 1 / 3.6, label: 'km/h'},
            mph: {factor: 0.44704, label: 'mph'},
            knot: {factor: 0.514444, label: 'knot'},
            knots: {factor: 0.514444, label: 'knot'},
        },
    },
};

const TEMP_ALIASES = {
    c: 'C', '°c': 'C', celsius: 'C', '摄氏度': 'C', '摄氏': 'C',
    f: 'F', '°f': 'F', fahrenheit: 'F', '华氏度': 'F', '华氏': 'F',
    k: 'K', kelvin: 'K', '开尔文': 'K',
};

const CURRENCY_ALIASES = {
    usd: 'USD', '$': 'USD', '美元': 'USD', '美金': 'USD',
    cny: 'CNY', rmb: 'CNY', '¥': 'CNY', '￥': 'CNY', '人民币': 'CNY', '元': 'CNY',
    eur: 'EUR', '€': 'EUR', '欧元': 'EUR',
    jpy: 'JPY', '日元': 'JPY',
    gbp: 'GBP', '£': 'GBP', '英镑': 'GBP',
    hkd: 'HKD', '港币': 'HKD', '港元': 'HKD',
    twd: 'TWD', '台币': 'TWD', '新台币': 'TWD',
    krw: 'KRW', '韩元': 'KRW',
    sgd: 'SGD', '新元': 'SGD',
    cad: 'CAD', '加元': 'CAD',
    aud: 'AUD', '澳元': 'AUD',
    chf: 'CHF', '瑞郎': 'CHF',
};

export const DEFAULT_RATES_USD = {
    USD: 1,
    CNY: 7.25,
    EUR: 0.92,
    JPY: 150.0,
    GBP: 0.79,
    HKD: 7.78,
    TWD: 32.2,
    KRW: 1380.0,
    SGD: 1.34,
    CAD: 1.38,
    AUD: 1.53,
    CHF: 0.88,
};

function convertTemperature(value, from, to) {
    let celsius;
    if (from === 'C')
        celsius = value;
    else if (from === 'F')
        celsius = (value - 32) * 5 / 9;
    else
        celsius = value - 273.15;

    if (to === 'C')
        return celsius;
    if (to === 'F')
        return celsius * 9 / 5 + 32;
    return celsius + 273.15;
}

export function evaluateConversion(raw, liveRates = null) {
    const text = raw.trim();
    let amount;
    let fromKey;
    let toKey;

    const prefixMatch = text.match(
        /^([$¥￥€£])\s*(-?\d+(?:\.\d+)?)\s*(?:to|in|as|->|=|转|换算成|等于)\s*([^\s\d]+)$/i
    );
    if (prefixMatch) {
        fromKey = prefixMatch[1].toLowerCase();
        amount = Number(prefixMatch[2]);
        toKey = prefixMatch[3].toLowerCase();
    } else {
        const m = text.match(
            /^(-?\d+(?:\.\d+)?)\s*([^\s\d]+)\s*(?:to|in|as|->|=|转|换算成|等于)\s*([^\s\d]+)$/i
        );
        if (!m)
            return null;
        amount = Number(m[1]);
        fromKey = m[2].toLowerCase();
        toKey = m[3].toLowerCase();
    }

    if (!Number.isFinite(amount))
        return null;

    // 1. Temperature
    if (fromKey in TEMP_ALIASES && toKey in TEMP_ALIASES) {
        const f = TEMP_ALIASES[fromKey];
        const t = TEMP_ALIASES[toKey];
        const converted = convertTemperature(amount, f, t);
        const formatted = formatNumber(Number(converted.toFixed(4)));
        return {
            value: converted,
            formatted,
            display: `${formatted} °${t}`,
            source: `${amount} °${f}`,
            category: _('Temperature Conversion'),
            isCurrency: false,
        };
    }

    // 2. Standard unit groups
    for (const group of Object.values(UNIT_GROUPS)) {
        if (fromKey in group.units && toKey in group.units) {
            const fromUnit = group.units[fromKey];
            const toUnit = group.units[toKey];
            const converted = (amount * fromUnit.factor) / toUnit.factor;
            const formatted = formatNumber(Number(converted.toPrecision(8)));
            return {
                value: converted,
                formatted,
                display: `${formatted} ${toUnit.label}`,
                source: `${amount} ${fromUnit.label}`,
                category: group.label(),
                isCurrency: false,
            };
        }
    }

    // 3. Currency
    if (fromKey in CURRENCY_ALIASES && toKey in CURRENCY_ALIASES) {
        const fromCode = CURRENCY_ALIASES[fromKey];
        const toCode = CURRENCY_ALIASES[toKey];
        const rates = liveRates || DEFAULT_RATES_USD;
        if (rates[fromCode] && rates[toCode]) {
            const converted = (amount / rates[fromCode]) * rates[toCode];
            const formatted = converted.toFixed(2);
            return {
                value: converted,
                formatted,
                display: `${formatted} ${toCode}`,
                source: `${amount} ${fromCode}`,
                category: liveRates ? _('Live Currency Conversion') : _('Currency Conversion (Offline Reference)'),
                isCurrency: true,
            };
        }
    }

    return null;
}
