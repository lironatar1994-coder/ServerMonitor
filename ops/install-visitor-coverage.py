#!/usr/bin/env python3
"""Install missing public-site signals without changing application builds or CMS data."""
from pathlib import Path
import json
import re
import shutil
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
BESTPRESENT = 'bestpresent.gift.conf'


def public_pages_pattern():
    pages = json.loads(Path(__file__).with_name('bestpresent-pages.json').read_text())
    return '(?:' + '|'.join(re.escape(page) for page in pages) + ')$'


def bestpresent_tracker(source):
    rules = json.loads(Path(__file__).with_name('bestpresent-clicks.json').read_text())
    # Publish only selectors and fixed codes. Translations stay on the monitor.
    selectors = {kind: [[key, row[0]] for key, row in entries.items() if row[0]]
                 for kind, entries in rules.items()}
    marker = 'const clickRules = null;'
    if source.count(marker) != 1:
        raise RuntimeError('Missing BestPresent click rules placeholder')
    return source.replace(marker, 'const clickRules = ' + json.dumps(selectors) + ';')


def monitor_include(config, snippet):
    if config == BESTPRESENT:
        return '    include /etc/nginx/snippets/monitor-*-bestpresent.gift.conf;'
    return f'    include {snippet};'


def restrict_gift_hosts(config, lines):
    if config != BESTPRESENT:
        return lines
    # This TLS server also serves wildcard gift hosts.
    result = []
    for line in lines:
        result.append(line)
        if line.startswith('location '):
            result.append('    if ($host != bestpresent.gift) { return 404; }')
    return result


SITES = [
    (BESTPRESENT, ['bestpresent.gift'], '', 'https://bestpresent.gift/', False, {'engagement': 'scroll'}),
    ('pinhasratzon.co.il.conf', ['pinhasratzon.co.il', 'www.pinhasratzon.co.il'], '', 'https://pinhasratzon.co.il/', False),
    ('dfusreuven.co.il.conf', ['dfusreuven.co.il', 'www.dfusreuven.co.il'], '', 'https://www.dfusreuven.co.il/', False),
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/Koralevents2', 'https://lawebs.co.il/Koralevents2', False),
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/Koralevents', 'https://lawebs.co.il/Koralevents', False),
    # Alenu's reserve-duty pages (/miluim, /miluim-guide, ...) are a separate site with their own
    # endpoint and identity; listed first because the first matching map entry wins.
    ('alenu.co.il.conf', ['alenu.co.il', 'www.alenu.co.il'], '', 'https://alenu.co.il/miluim', False,
     {'scope': 'miluim', 'match': '/miluim', 'engagement': True}),
    ('alenu.co.il.conf', ['alenu.co.il', 'www.alenu.co.il'], '', 'https://alenu.co.il/', False, {'engagement': True}),
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/cv', 'https://lawebs.co.il/cv/', False),
    # Customer storefronts only; kitchen, admin and platform routes stay untagged.
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/PizzaManager/p', 'https://lawebs.co.il/PizzaManager/', False),
    # The game: its page views here, its play log (public/js/playlog.js) through the same endpoint. The old
    # address stays for apps installed from it and for tries still kept on a device.
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/shay', 'https://lawebs.co.il/shay/', False),
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '/kaid', 'https://lawebs.co.il/shay/', False),
    ('lawebs.co.il.conf', ['lawebs.co.il', 'www.lawebs.co.il'], '', 'https://lawebs.co.il/', False),
]
# Native collectors (Seder, PDF Studio) and internal or unmeasured apps under lawebs.co.il
# must not inherit the LA webs portfolio tag.
LAWEBS_UNTRACKED = 'seder|PinhasRatzon|pinhasratzon|pdf-studio|PizzaManager(?!/p(?:/|$))|cv-manager|alenu|alenu-crm|maavar|desk|allsee|videos|rc|yomuledet|ball-coaster|bestpresent|mila-tova-crm|easy-upload|life|gameprototype'

def server_blocks(text):
    # Track braces while ignoring quoted strings/comments in the Nginx syntax.
    tokens = list(re.finditer(r'"(?:\\.|[^"\\])*"|\x27(?:\\.|[^\x27\\])*\x27|\#[^\n]*|\bserver\s*\{|[{}]', text))
    depth, start = 0, None
    for token in tokens:
        value = token.group()
        if value.startswith('server') and depth == 0:
            start = token.start(); depth = 1
        elif value == '{' and start is not None: depth += 1
        elif value == '}' and start is not None:
            depth -= 1
            if depth == 0:
                yield start, token.end()
                start = None

def scope_suffix(extra):
    scope = (extra[0] if extra else {}).get('scope', '')
    if scope and not re.fullmatch('[a-z0-9-]{1,32}', scope): raise RuntimeError('Invalid scope: ' + scope)
    return '-' + scope if scope else ''

def endpoint_attributes(kind, opts):
    suffix = scope_suffix([opts])
    return f' data-scope="{opts["scope"]}" data-endpoint="/.well-known/vee-{kind}-signal{suffix}"' if suffix else ''

def site_config(name):
    available = Path('/etc/nginx/sites-available') / name
    return available if available.exists() else Path('/etc/nginx/sites-enabled') / name

def main():
    key = Path('/root/.visitor-signal-key').read_text().strip()
    if not re.fullmatch('[0-9a-fA-F]{64}', key): raise RuntimeError('Invalid signal key')
    backup = Path('/root/server-monitor-backups') / ('visitor-coverage-' + time.strftime('%Y%m%d-%H%M%S'))
    backup.mkdir(mode=0o700, parents=True)
    originals = {}
    def write(path, content, mode=None):
        path = Path(path)
        if path not in originals:
            originals[path] = path.read_bytes() if path.exists() else None
            if path.exists(): shutil.copy2(path, backup / str(path).replace('/', '_'))
        path.write_text(content)
        if mode is not None: path.chmod(mode)
    try:
        asset = Path('/var/lib/server-monitor')
        asset.mkdir(mode=0o755, exist_ok=True)
        tracker = (ROOT / 'ops/visitor-tracker.js').read_text()
        write(asset / 'visitor-tracker.js', tracker, 0o644)
        write(asset / 'bestpresent-visitor.js', bestpresent_tracker(tracker), 0o644)
        maps = ['map "$host:$uri" $monitor_navigation_tag {', '    default "";',
                f'    ~^((www\\.)?lawebs\\.co\\.il):/({LAWEBS_UNTRACKED})(/|$) "";',
                '    ~^(www\\.)?dfusreuven\\.co\\.il:/(admin|api|supplier)([/.]|$) "";',
                '    ~^(www\\.)?alenu\\.co\\.il:/(desk|alenu-crm)(/|$) "";']
        for config, hosts, prefix, site, native, *extra in SITES:
            opts = extra[0] if extra else {}
            host_pattern = '(?:' + '|'.join(re.escape(host) for host in hosts) + ')'
            suffix = re.escape(opts['match']) if opts.get('match') else re.escape(prefix) + '(?:/|$)' if prefix else '/'
            if config == BESTPRESENT:
                suffix = public_pages_pattern()
            attributes = endpoint_attributes('visitor', opts)
            if opts.get('engagement'):
                attributes += ' data-engagement="scroll"' if opts['engagement'] == 'scroll' else ' data-engagement="1"'
            tag = f'<script defer src="/.well-known/server-monitor-visitor.js" data-prefix="{prefix}" data-native-rewrite="{int(native)}"{attributes}></script>'
            maps.append(f"    ~^{host_pattern}:{suffix} '{tag}';")
        maps.append('}')
        write('/etc/nginx/conf.d/server-monitor-navigation.conf', '\n'.join(maps) + '\n', 0o644)
        configs = sorted(set(row[0] for row in SITES))
        patched_proxies = set()
        def uncompress(path):
            path = Path(path)
            if path in patched_proxies: return
            patched_proxies.add(path)
            text = path.read_text()
            # Explicit per-location header survives other proxy_set_header directives.
            pattern = r'(proxy_pass\s+[^;]+;)(?!\n\s*proxy_set_header Accept-Encoding)'
            updated = re.sub(pattern, r'\1\n    proxy_set_header Accept-Encoding "";', text)
            if updated != text: write(path, updated)
            for include in re.findall(r'include\s+(/etc/nginx/snippets/[^;*]+);', text):
                if 'visitor-signal' not in include and 'monitor-navigation' not in include: uncompress(include)
        for config in configs:
            snippet = Path('/etc/nginx/snippets') / ('monitor-navigation-' + config)
            rows = [row for row in SITES if row[0] == config]
            tracker_name = 'bestpresent-visitor.js' if config == BESTPRESENT else 'visitor-tracker.js'
            content = ['sub_filter_once on;', "sub_filter '<head>' '<head>$monitor_navigation_tag';",
                       'location = /.well-known/server-monitor-visitor.js {',
                       f'    alias /var/lib/server-monitor/{tracker_name};',
                       '    default_type application/javascript;',
                       '    add_header Cache-Control "no-cache";', '}']
            for _, hosts, prefix, site, native, *extra in rows:
                content += [f'location = {prefix}/.well-known/vee-visitor-signal{scope_suffix(extra)} {{',
                    '    limit_except POST { deny all; }', '    client_max_body_size 16k;',
                    '    proxy_pass http://127.0.0.1:4010/serve-monitor/api/browser-signals/site;',
                    '    proxy_set_header Content-Type application/json;',
                    f'    proxy_set_header X-Visitor-Signal-Key "{key}";',
                    f'    proxy_set_header X-Visitor-Site-Url "{site}";',
                    '    proxy_set_header X-Visitor-IP $remote_addr;',
                    '    proxy_set_header X-Visitor-User-Agent $http_user_agent;', '}']
            write(snippet, '\n'.join(restrict_gift_hosts(config, content)) + '\n', 0o600)
            conf = site_config(config)
            text = conf.read_text()
            include = monitor_include(config, snippet)
            blocks = list(server_blocks(text))
            for start, end in reversed(blocks):
                block = text[start:end]
                serving = 'location ' in block or re.search(r'include\s+/etc/nginx/snippets/[^;]*locations\.conf;', block)
                if re.search(r'listen\s+[^;]*443', block) and serving and include not in block:
                    block = block[:-1] + '\n' + include + '\n}'
                    text = text[:start] + block + text[end:]
            if include not in text: raise RuntimeError('No serving TLS block found: ' + config)
            write(conf, text)
            if config != BESTPRESENT:
                uncompress(conf)
        subprocess.run(['nginx', '-t'], check=True, capture_output=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        print(f'Visitor coverage installed for {len(SITES)} sites; backup: ' + str(backup))
    except BaseException:
        for path, original in originals.items():
            if original is None: path.unlink(missing_ok=True)
            else: path.write_bytes(original)
        subprocess.run(['nginx', '-t'], check=False, capture_output=True)
        raise

if __name__ == '__main__': main()
