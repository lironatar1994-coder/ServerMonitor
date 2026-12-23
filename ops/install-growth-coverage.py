#!/usr/bin/env python3
"""Anonymous business actions on canonical public sites; native navigation stays intact."""
from pathlib import Path
import importlib.util
import re
import shutil
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('visitor_install', ROOT / 'ops/install-visitor-coverage.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
SITES = [
    (helper.BESTPRESENT, 'bestpresent.gift', '', 'https://bestpresent.gift/'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/Koralevents2', 'https://lawebs.co.il/Koralevents2'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/Koralevents', 'https://lawebs.co.il/Koralevents'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/seder', 'https://lawebs.co.il/seder'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/pdf-studio', 'https://lawebs.co.il/pdf-studio/'),
    ('alenu.co.il.conf', 'alenu.co.il', '', 'https://alenu.co.il/miluim', {'scope': 'miluim', 'match': '/miluim'}),
    ('alenu.co.il.conf', 'alenu.co.il', '', 'https://alenu.co.il/'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/cv', 'https://lawebs.co.il/cv/'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/shay', 'https://lawebs.co.il/shay/'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '/kaid', 'https://lawebs.co.il/shay/'),
    ('lawebs.co.il.conf', 'lawebs.co.il', '', 'https://lawebs.co.il/'),
    ('vee-app.co.il.conf', 'vee-app.co.il', '/OnYourWay', 'https://vee-app.co.il/OnYourWay'),
    ('vee-app.co.il.conf', 'vee-app.co.il', '', 'https://vee-app.co.il/'),
    ('dfusreuven.co.il.conf', 'dfusreuven.co.il', '', 'https://www.dfusreuven.co.il/'),
    ('pinhasratzon.co.il.conf', 'pinhasratzon.co.il', '', 'https://pinhasratzon.co.il/'),
    ('miryamzelig.co.il.conf', 'miryamzelig.co.il', '', 'https://miryamzelig.co.il/'),
    ('sosbaderech.co.il.conf', 'sosbaderech.co.il', '', 'https://sosbaderech.co.il/'),
]
# Private, internal or unmeasured apps under lawebs.co.il: no action tag.
LAWEBS_UNTRACKED = 'PinhasRatzon|admin|login|dashboard|PizzaManager|cv-manager|alenu|alenu-crm|maavar|desk|allsee|videos|rc|yomuledet|ball-coaster|bestpresent|mila-tova-crm|easy-upload|life|gameprototype'

def main():
    key = Path('/root/.visitor-signal-key').read_text().strip()
    if not re.fullmatch('[0-9a-fA-F]{64}', key): raise RuntimeError('Invalid signal key')
    backup = Path('/root/server-monitor-backups') / ('growth-coverage-' + time.strftime('%Y%m%d-%H%M%S'))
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
        asset = Path('/var/lib/server-monitor'); asset.mkdir(mode=0o755, exist_ok=True)
        write(asset / 'growth-tracker.js', (ROOT / 'ops/growth-tracker.js').read_text(), 0o644)
        write(asset / 'portfolio-tracker.js', (ROOT / 'ops/portfolio-tracker.js').read_text(), 0o644)
        maps = ['map "$host:$uri" $monitor_growth_tag {', '    default "";',
            '    ~*^(www\\.)?vee-app\\.co\\.il:/(maavar|Manager_Site|serve-monitor|pdf-studio|Miryam_Zelig|api|admin|login|dashboard)(/|$) "";',
            f'    ~*^(www\\.)?lawebs\\.co\\.il:/({LAWEBS_UNTRACKED})(/|$) "";',
            '    ~*^(www\\.)?alenu\\.co\\.il:/(desk|alenu-crm)(/|$) "";']
        for config, host, prefix, site, *extra in SITES:
            opts = extra[0] if extra else {}
            suffix = re.escape(opts['match']) if opts.get('match') else re.escape(prefix) + '(?:/|$)' if prefix else '/'
            tag = f'<script defer src="/.well-known/server-monitor-growth.js" data-prefix="{prefix}"{helper.endpoint_attributes("growth", opts)}></script>'
            if host == 'lawebs.co.il' and not prefix:
                tag += '<script defer src="/.well-known/server-monitor-portfolio.js"></script>'
            if config == helper.BESTPRESENT:
                maps.append(f"    ~^{re.escape(host)}:{helper.public_pages_pattern()} '{tag}';")
                continue
            maps.append(f"    ~^(?:www\\.)?{re.escape(host)}:{suffix} '{tag}';")
        maps.append('}')
        write('/etc/nginx/conf.d/server-monitor-growth.conf', '\n'.join(maps)+'\n', 0o644)
        seen = set()
        def uncompress(path):
            path = Path(path)
            if path in seen: return
            seen.add(path)
            content = path.read_text()
            updated = re.sub(r'(proxy_pass\s+[^;]+;)(?!\n\s*proxy_set_header Accept-Encoding)', r'\1\n    proxy_set_header Accept-Encoding "";', content)
            if updated != content: write(path, updated)
            for include in re.findall(r'include\s+(/etc/nginx/snippets/[^;*]+);', content):
                if not any(token in include for token in ['visitor-signal', 'monitor-navigation', 'monitor-growth']): uncompress(include)
        for config in sorted(set(row[0] for row in SITES)):
            snippet = Path('/etc/nginx/snippets') / ('monitor-growth-' + config)
            navigation = Path('/etc/nginx/snippets') / ('monitor-navigation-' + config)
            content = []
            if navigation.exists():
                navtext = navigation.read_text()
                navtext = navtext.replace("'<head>$monitor_navigation_tag';", "'<head>$monitor_navigation_tag$monitor_growth_tag';")
                write(navigation, navtext)
            else:
                # Existing sites may already set sub_filter_once for canonical
                # URL rewrites; preserve that setting (HTML has one head).
                content += ["sub_filter '<head>' '<head>$monitor_growth_tag';"]
            content += ['location = /.well-known/server-monitor-growth.js {',
                '    alias /var/lib/server-monitor/growth-tracker.js;', '    default_type application/javascript;',
                '    add_header Cache-Control "no-cache";', '}']
            # Tracked short links (`/l/<code>`) redirect to the site with campaign tags.
            content += ['location ^~ /l/ {', '    limit_except GET { deny all; }',
                '    proxy_pass http://127.0.0.1:4010/serve-monitor/api/go/;',
                '    proxy_set_header X-Link-Host $host;', '    proxy_set_header X-Visitor-IP $remote_addr;', '}']
            if config == 'lawebs.co.il.conf':
                content += ['location = /.well-known/server-monitor-portfolio.js {',
                    '    alias /var/lib/server-monitor/portfolio-tracker.js;',
                    '    default_type application/javascript;', '    add_header Cache-Control "no-cache";', '}']
            for _, host, prefix, site, *extra in [row for row in SITES if row[0] == config]:
                content += [f'location = {prefix}/.well-known/vee-growth-signal{helper.scope_suffix(extra)} {{',
                    '    limit_except POST { deny all; }', '    client_max_body_size 16k;',
                    '    proxy_pass http://127.0.0.1:4010/serve-monitor/api/browser-signals/site;',
                    '    proxy_set_header Content-Type application/json;',
                    f'    proxy_set_header X-Visitor-Signal-Key "{key}";',
                    f'    proxy_set_header X-Visitor-Site-Url "{site}";',
                    '    proxy_set_header X-Visitor-IP $remote_addr;',
                    '    proxy_set_header X-Visitor-User-Agent $http_user_agent;', '}']
            write(snippet, '\n'.join(helper.restrict_gift_hosts(config, content))+'\n', 0o600)
            conf = helper.site_config(config)
            conftext = conf.read_text(); include = helper.monitor_include(config, snippet)
            for start, end in reversed(list(helper.server_blocks(conftext))):
                block = conftext[start:end]
                serving = 'location ' in block or re.search(r'include\s+/etc/nginx/snippets/[^;]*locations\.conf;', block)
                if re.search(r'listen\s+[^;]*443', block) and serving and include not in block:
                    conftext = conftext[:start] + block[:-1] + '\n' + include + '\n}' + conftext[end:]
            if include not in conftext: raise RuntimeError('No serving TLS block: '+config)
            write(conf, conftext)
            if config != helper.BESTPRESENT:
                uncompress(conf)
        validation = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
        if validation.returncode:
            raise RuntimeError('Nginx validation failed: ' + validation.stderr[-1800:])
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        print(f'Growth coverage installed for {len(SITES)} canonical sites; backup: '+str(backup))
    except BaseException:
        for path, original in originals.items():
            if original is None: path.unlink(missing_ok=True)
            else: path.write_bytes(original)
        subprocess.run(['nginx', '-t'], capture_output=True)
        raise

if __name__ == '__main__': main()
