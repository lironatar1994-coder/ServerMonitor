const fs = require('fs');

const DEFAULT_TAIL_BYTES = 65536;
const VISITOR_TAIL_BYTES = 2097152;
const CLASSIFICATION_RULESET_VERSION = '2026-12-24.1';

const botUserAgentPatterns = [
    /bot/i,
    /crawler/i,
    /spider/i,
    /crawl/i,
    /slurp/i,
    /bingpreview/i,
    /facebookexternalhit/i,
    /embedly/i,
    /quora link preview/i,
    /outbrain/i,
    /pinterest/i,
    /vkshare/i,
    /telegrambot/i,
    /whatsapp/i,
    /discordbot/i,
    /linkedinbot/i,
    /twitterbot/i,
    /google-inspectiontool/i,
    /pagespeed/i,
    /lighthouse/i,
    /headlesschrome/i,
    /python-requests/i,
    /python\/\d/i,
    /aiohttp/i,
    /curl/i,
    /wget/i,
    /go-http-client/i,
    /java\//i,
    /libwww-perl/i,
    /httpclient/i,
    /axios/i,
    /gobuster/i,
    /libredtail/i,
    /l9scan/i,
    /l9explore/i,
    /leakix/i,
    /censys/i,
    /zgrab/i,
    /masscan/i,
    /nuclei/i,
    /nikto/i,
    /sqlmap/i,
    /palo alto networks/i,
    /cortex-xpanse/i,
    /cms-checker/i,
    /cve-\d/i,
    /internet[- ](?:measurement|census|scanner)/i,
    /windowspowershell/i,
    /wordpress\//i,
    /modatscanner/i,
    /infrawatch/i,
    /google-read-aloud/i,
    /cyberconvoyscout/i,
    /\bodin\b/i,
    // Our own health checks and review sessions, scripts and the Claude desktop browser.
    /servermonitor-/i,
    /(?:^|[- ])(?:release[- ]audit|deployment[- ]audit)(?:\/|$)/i,
    /^node$/i,
    /node-fetch|undici/i,
    /powershell/i,
    /\bclaude\/\d/i,
    // Verification, inventory and preview services that render pages like a browser.
    /googleother/i,
    /site-verification/i,
    /dataprovider/i,
    /builtwith/i,
    /visionheight/i,
    /websiphon/i,
    /^mozilla\/5\.0 \(compatible\)$/i,
    // Shapes no real browser sends: no platform section, a `compatible; Tool/1.0` tag,
    // Chrome without its engine token, and self-described checking tools.
    /^mozilla\/5\.0(?:$|\s+(?!\())/i,
    /\(compatible; (?!msie|konqueror)[^;)]*\/\d/i,
    /^mozilla\/5\.0 \([^)]*\) chrome\//i,
    /scanner|checker|validator|enricher|urllib/i
];

const distributedAutomationFingerprints = [
    {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1',
        ipPrefixes: [
            '43.130.', '43.131.', '43.134.', '43.135.', '43.153.', '43.155.',
            '43.156.', '43.157.', '43.159.', '43.160.', '43.161.', '43.162.',
            '43.164.', '43.165.', '43.166.', '43.167.', '49.51.', '124.156.',
            '162.14.', '170.106.',
            // Further Tencent Cloud ranges seen with the same fingerprint (2026-10).
            '1.12.', '1.13.', '43.154.', '43.158.', '43.163.', '101.32.', '119.28.', '129.226.', '139.155.', '150.109.'
        ],
        reason: 'distributed hosting fingerprint'
    },
    {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
        ipPrefixes: [
            '51.38.', '51.75.', '51.77.', '51.89.', '51.91.', '57.129.',
            '141.94.', '141.95.', '145.239.', '149.202.', '151.80.', '213.32.',
            '217.182.'
        ],
        reason: 'distributed crawl fingerprint'
    }
];

const suspiciousPathPatterns = [
    /\/wp-admin/i,
    /\/wp-login\.php/i,
    /\/wp-content/i,
    /\/xmlrpc\.php/i,
    /\/phpmyadmin/i,
    /\/\.env/i,
    /\/vendor\/phpunit/i,
    /\/cgi-bin/i,
    /\/boaform/i,
    /\/HNAP1/i,
    /\/etc\/passwd/i,
    /\/actuator/i,
    /\/solr/i,
    /\/server-status/i,
    /\/\.git(?:\/|$)/i,
    /\/\.svn(?:\/|$)/i,
    /\/\.hg(?:\/|$)/i,
    /\/\.aws(?:\/|$)/i,
    /\/\.docker(?:\/|$)/i,
    /\/phpinfo(?:\.php)?(?:\/|$)/i,
    /\/info\.php(?:\/|$)/i,
    /\/composer\.(?:json|lock)(?:\/|$)/i,
    /\/docker-compose\.ya?ml(?:\/|$)/i,
    /\/\.?aws\/credentials(?:\/|$)/i,
    /\/owa\/auth/i,
    /\/autodiscover\//i
];

const nonPageViewPathPatterns = [
    /\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav|bin|fbx|glb|gltf|kmp)$/i,
    /(?:^|\/)(?:_next|api|\.well-known)(?:\/|$)/i,
    /^\/(?:api|assets|brand|fonts|images?|static)(?:\/|$)/i,
    /(?:^|\/)data(?:image\/|:)/i,
    /^\/(?:robots\.txt|sitemap(?:-[^/]+)?\.xml)$/i,
    /\.(?:avif|css|eot|otf|ttf|gif|ico|jpe?g|js|json|map|mjs|mp4|pdf|png|svg|txt|wasm|webm|webmanifest|webp|woff2?|xml)$/i
];

function readLogTail(logPath, tailBytes = DEFAULT_TAIL_BYTES) {
    if (!logPath || !fs.existsSync(logPath)) return [];

    const fd = fs.openSync(logPath, 'r');
    try {
        const stat = fs.fstatSync(fd);
        const bufferSize = Math.min(stat.size, tailBytes);
        const buffer = Buffer.alloc(bufferSize);
        const position = Math.max(0, stat.size - bufferSize);

        fs.readSync(fd, buffer, 0, bufferSize, position);

        return buffer.toString('utf-8').split('\n').filter((line) => line.trim().length > 0);
    } finally {
        fs.closeSync(fd);
    }
}

function splitConfig(value) {
    return (value || '')
        .split('|')
        .map((part) => part.trim())
        .filter(Boolean);
}

// `/cv` owns the whole segment (`/cv`, `/cv/...`, never `/cv-manager`); `/miluim*` owns every path
// that starts with `/miluim` (`/miluim`, `/miluim-guide.html`), for page families outside one folder.
function pathMatches(path, filter) {
    const value = String(filter || '').trim();
    // =/ matches the root alone, and =/start never includes descendants.
    if (value.startsWith('=/')) return path === value.slice(1);
    if (value.endsWith('*')) return value.length > 2 && String(path).startsWith(value.slice(0, -1));
    const base = value.replace(/\/$/, '');
    return path === base || String(path).startsWith(base + '/');
}

const matchesAny = (path, filters) => splitConfig(filters).some((filter) => pathMatches(path, filter));

/** Whether a referrer is a page of one of these hosts under one of these paths (both as the catalog writes them). */
function isPageOf(referrer, hosts, filters) {
    let url;
    try { url = new URL(referrer); } catch { return false; }
    return splitConfig(hosts).includes(url.hostname) && matchesAny(url.pathname, filters);
}

function isTargetAppLine(line, appName, logFilter, logHost, logExclude, parsedEntry) {
    const entry = parsedEntry || parseNginxAccessLine(line);
    if (!entry) return false;

    const allowedHosts = splitConfig(logHost).map((host) => host.toLowerCase());
    if (allowedHosts.length && (!entry.host || !allowedHosts.includes(entry.host.toLowerCase()))) {
        return false;
    }

    const excludedPaths = splitConfig(logExclude);
    if (excludedPaths.some((filter) => pathMatches(entry.path, filter))) return false;

    if (logFilter) {
        return splitConfig(logFilter).some((filter) => pathMatches(entry.path, filter));
    }
    if (appName === 'PDF Generator') return entry.path.includes('/text-to-pdf');
    if (appName === 'Vee Main App' && !logExclude) {
        return !entry.path.includes('/text-to-pdf') && !entry.path.includes('/serve-monitor');
    }
    return true;
}

function parseNginxAccessLine(line) {
    const match = line.match(/^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"(\S+)\s+([^\s"]+)(?:\s+[^"]*)?"\s+(\d{3})\s+\S+\s+"([^"]*)"\s+"([^"]*)"(?:\s+"([^"]*)")?/);
    if (!match) return null;

    const [, ip, timestamp, method, rawPath, status, referrer, userAgent, host] = match;
    const path = rawPath.split('?')[0] || rawPath;

    return {
        ip,
        timestamp,
        method,
        path,
        status: parseInt(status, 10),
        referrer,
        userAgent,
        host: host || null
    };
}

function parseAccessLogTimestamp(timestamp) {
    if (!timestamp) return 0;

    const monthMap = {
        Jan: 0,
        Feb: 1,
        Mar: 2,
        Apr: 3,
        May: 4,
        Jun: 5,
        Jul: 6,
        Aug: 7,
        Sep: 8,
        Oct: 9,
        Nov: 10,
        Dec: 11
    };
    const match = timestamp.toString().match(/^(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:\s+([+-])(\d{2})(\d{2}))?/);
    if (!match) {
        const parsed = Date.parse(timestamp);
        return Number.isNaN(parsed) ? 0 : parsed;
    }

    const [, day, month, year, hour, minute, second, sign, offsetHour, offsetMinute] = match;
    const localTime = Date.UTC(Number(year), monthMap[month] ?? 0, Number(day), Number(hour), Number(minute), Number(second));
    if (!sign) return localTime;
    const offset = ((Number(offsetHour) * 60) + Number(offsetMinute)) * 60 * 1000;
    return sign === '+' ? localTime - offset : localTime + offset;
}

function getBotClassification(entry, rawLine = '') {
    const userAgent = (entry?.userAgent || '').trim();
    const path = entry?.path || '';
    const method = entry?.method || '';

    if (!userAgent || userAgent === '-') {
        return { classification: 'bot', confidence: 100, reason: 'missing user agent' };
    }
    if (botUserAgentPatterns.some((pattern) => pattern.test(userAgent))) {
        return { classification: 'bot', confidence: 100, reason: 'bot user agent' };
    }
    if (suspiciousPathPatterns.some((pattern) => pattern.test(path))) {
        return { classification: 'bot', confidence: 100, reason: 'scanner path' };
    }
    if (['PROPFIND', 'OPTIONS', 'CONNECT', 'TRACE'].includes(method)) {
        return { classification: 'bot', confidence: 100, reason: 'scanner method' };
    }
    if (/sql|eval\(|etc\/passwd|base64_decode|union.*select/i.test(rawLine)) {
        return { classification: 'bot', confidence: 100, reason: 'attack signature' };
    }

    const fingerprint = distributedAutomationFingerprints.find((candidate) =>
        userAgent === candidate.userAgent &&
        candidate.ipPrefixes.some((prefix) => (entry?.ip || '').startsWith(prefix))
    );
    if (fingerprint) {
        return { classification: 'likely_bot', confidence: 95, reason: fingerprint.reason };
    }
    // Data-centre networks rarely carry people; browsers can still prove themselves by interacting.
    const network = require('./networks').hostingNetwork(entry?.ip);
    if (network) {
        return { classification: 'likely_bot', confidence: 80, reason: 'hosting network' };
    }

    return { classification: 'candidate', confidence: 0, reason: null };
}

function getBotReason(entry, rawLine = '') {
    return getBotClassification(entry, rawLine).reason || '';
}

function isPageView(entry) {
    const method = (entry?.method || '').toUpperCase();
    const path = entry?.path || '';
    const status = Number(entry?.status) || 0;
    if (method !== 'GET') return false;
    if (status < 200 || status >= 300) return false;
    if (!path.startsWith('/')) return false;
    return !isAssetPath(path);
}

/** Files, APIs and the measurement's own addresses: what a page asks for, never a page. */
function isAssetPath(path) {
    return nonPageViewPathPatterns.some((pattern) => pattern.test(path));
}

function getAgentType(entry, rawLine = '') {
    if (getBotReason(entry, rawLine)) return 'Bot';

    const userAgent = entry?.userAgent || '';
    if (/Mobile|Android|iPhone|iPad|iPod/i.test(userAgent)) return 'Mobile';
    if (/Windows|Macintosh|Linux|X11/i.test(userAgent)) return 'Desktop';

    return 'Unknown';
}

function isAttackLine(line, entry) {
    return Boolean(
        suspiciousPathPatterns.some((pattern) => pattern.test(entry?.path || '')) ||
        /PROPFIND|sql|eval\(|etc\/passwd|base64_decode|union.*select/i.test(line)
    );
}

function parseNginxLogMetrics(logPath, appName, logFilter, logHost, logExclude) {
    if (!logPath || !fs.existsSync(logPath)) {
        return { visitors: 0, requests: 0, attacks: 0, total_requests: 0, bot_requests: 0, bot_visitors: 0 };
    }

    try {
        const lines = readLogTail(logPath);
        const humanIps = new Set();
        const botIps = new Set();
        let humanRequests = 0;
        let botRequests = 0;
        let totalRequests = 0;
        let attacks = 0;

        lines.forEach((line) => {
            const entry = parseNginxAccessLine(line);
            if (!entry) return;
            if (!isTargetAppLine(line, appName, logFilter, logHost, logExclude, entry)) return;

            totalRequests++;

            if (isAttackLine(line, entry)) attacks++;

            const botReason = getBotReason(entry, line);
            if (botReason) {
                botRequests++;
                if (entry.ip) botIps.add(entry.ip);
                return;
            }

            humanRequests++;
            if (entry.ip) humanIps.add(entry.ip);
        });

        return {
            visitors: humanIps.size,
            requests: humanRequests,
            attacks,
            total_requests: totalRequests,
            bot_requests: botRequests,
            bot_visitors: botIps.size
        };
    } catch (error) {
        console.error('Error parsing log:', error.message);
        return { visitors: 0, requests: 0, attacks: 0, total_requests: 0, bot_requests: 0, bot_visitors: 0 };
    }
}

function getRecentVisitors(logPath, appName, logFilter, logHost, logExclude, limit = 100) {
    if (!logPath || !fs.existsSync(logPath)) return [];

    const lines = readLogTail(logPath, VISITOR_TAIL_BYTES);
    const visitors = [];

    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        const entry = parseNginxAccessLine(line);
        if (!entry) continue;
        if (!isTargetAppLine(line, appName, logFilter, logHost, logExclude, entry)) continue;

        const botReason = getBotReason(entry, line);
        visitors.push({
            ip: entry.ip,
            timestamp: entry.timestamp,
            method: entry.method,
            path: entry.path,
            status: entry.status,
            agent: getAgentType(entry, line),
            is_bot: Boolean(botReason),
            bot_reason: botReason || null,
            classification: botReason ? 'bot' : 'candidate'
        });

        if (visitors.length >= limit) break;
    }

    return visitors;
}

function incrementCount(map, key) {
    if (!key && key !== 0) return;
    const normalizedKey = key.toString();
    map.set(normalizedKey, (map.get(normalizedKey) || 0) + 1);
}

function getTopCounts(map, limit = 5) {
    return Array.from(map.entries())
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, limit)
        .map(([value, count]) => ({ value, count }));
}

function getUniqueVisitors(logPath, appName, logFilter, logHost, logExclude, limit = 250) {
    if (!logPath || !fs.existsSync(logPath)) {
        return {
            summary: {
                total_unique: 0,
                candidate_unique: 0,
                bot_unique: 0,
                mixed_unique: 0,
                total_requests: 0,
                candidate_requests: 0,
                bot_requests: 0
            },
            visitors: []
        };
    }

    const lines = readLogTail(logPath, VISITOR_TAIL_BYTES);
    const grouped = new Map();
    const candidateIps = new Set();
    const botIps = new Set();
    let totalRequests = 0;
    let candidateRequests = 0;
    let botRequests = 0;

    lines.forEach((line) => {
        const entry = parseNginxAccessLine(line);
        if (!entry?.ip) return;
        if (!isTargetAppLine(line, appName, logFilter, logHost, logExclude, entry)) return;

        totalRequests++;
        const timestampValue = parseAccessLogTimestamp(entry.timestamp);
        const botReason = getBotReason(entry, line);
        const isBot = Boolean(botReason);
        const agent = getAgentType(entry, line);

        if (isBot) {
            botRequests++;
            botIps.add(entry.ip);
        } else {
            candidateRequests++;
            candidateIps.add(entry.ip);
        }

        if (!grouped.has(entry.ip)) {
            grouped.set(entry.ip, {
                ip: entry.ip,
                first_seen: entry.timestamp,
                first_seen_value: timestampValue,
                last_seen: entry.timestamp,
                last_seen_value: timestampValue,
                requests: 0,
                candidate_requests: 0,
                bot_requests: 0,
                agents: new Map(),
                paths: new Map(),
                methods: new Map(),
                statuses: new Map(),
                bot_reasons: new Map()
            });
        }

        const visitor = grouped.get(entry.ip);
        visitor.requests++;
        if (isBot) {
            visitor.bot_requests++;
            incrementCount(visitor.bot_reasons, botReason);
        } else {
            visitor.candidate_requests++;
        }

        incrementCount(visitor.agents, agent);
        incrementCount(visitor.paths, entry.path);
        incrementCount(visitor.methods, entry.method);
        incrementCount(visitor.statuses, entry.status);

        if (!visitor.first_seen_value || timestampValue < visitor.first_seen_value) {
            visitor.first_seen = entry.timestamp;
            visitor.first_seen_value = timestampValue;
        }
        if (timestampValue >= visitor.last_seen_value) {
            visitor.last_seen = entry.timestamp;
            visitor.last_seen_value = timestampValue;
        }
    });

    const visitors = Array.from(grouped.values())
        .map((visitor) => {
            const topAgents = getTopCounts(visitor.agents, 3);
            const topBotReasons = getTopCounts(visitor.bot_reasons, 2);
            const isMixed = visitor.candidate_requests > 0 && visitor.bot_requests > 0;
            const isBotOnly = visitor.bot_requests > 0 && visitor.candidate_requests === 0;

            return {
                ip: visitor.ip,
                first_seen: visitor.first_seen,
                last_seen: visitor.last_seen,
                requests: visitor.requests,
                candidate_requests: visitor.candidate_requests,
                bot_requests: visitor.bot_requests,
                classification: isMixed ? 'Mixed' : isBotOnly ? 'Bot' : 'Candidate',
                agent: topAgents[0]?.value || 'Unknown',
                bot_reason: topBotReasons[0]?.value || null,
                paths: getTopCounts(visitor.paths, 5),
                methods: getTopCounts(visitor.methods, 4),
                statuses: getTopCounts(visitor.statuses, 4)
            };
        })
        .sort((left, right) => parseAccessLogTimestamp(right.last_seen) - parseAccessLogTimestamp(left.last_seen))
        .slice(0, limit);

    return {
        summary: {
            total_unique: grouped.size,
            candidate_unique: candidateIps.size,
            bot_unique: botIps.size,
            mixed_unique: Array.from(grouped.values()).filter((visitor) => visitor.candidate_requests > 0 && visitor.bot_requests > 0).length,
            total_requests: totalRequests,
            candidate_requests: candidateRequests,
            bot_requests: botRequests
        },
        visitors
    };
}

module.exports = {
    CLASSIFICATION_RULESET_VERSION,
    getAgentType,
    getBotClassification,
    getBotReason,
    getRecentVisitors,
    getUniqueVisitors,
    isAssetPath,
    isPageOf,
    isPageView,
    isTargetAppLine,
    matchesAny,
    pathMatches,
    parseAccessLogTimestamp,
    parseNginxAccessLine,
    parseNginxLogMetrics
};
