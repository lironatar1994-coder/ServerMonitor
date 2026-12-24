"""Which lawebs.co.il pages the two installers leave without a measurement tag."""
import importlib.util
from pathlib import Path
import re
import unittest


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The same anchors, and for actions the same ignored case, as the Nginx maps they write.
INSTALLERS = [(load('install-visitor-coverage'), 0), (load('install-growth-coverage'), re.IGNORECASE)]


class Untracked(unittest.TestCase):
    def test_bestpresent_click_rules(self):
        visitor = INSTALLERS[0][0]
        source = Path(__file__).with_name('visitor-tracker.js').read_text()
        compiled = visitor.bestpresent_tracker(source)
        self.assertIn('#menu-btn', compiled)
        self.assertNotIn('#menu-btn', source)
        self.assertNotIn('const clickRules = null;', compiled)
        with self.assertRaises(RuntimeError):
            visitor.bestpresent_tracker('missing marker')

    def test_bestpresent_public_routes(self):
        visitor, growth = [module for module, _ in INSTALLERS]
        pattern = re.compile(visitor.public_pages_pattern())
        for page in ('/', '/start', '/pricing', '/christmas-gift-website', '/for/birthday', '/for/thank-you'):
            self.assertTrue(pattern.match(page), page)
        for page in ('/account', '/create', '/g/code', '/start/secret', '/private', '/api/health',
                     '/for/private', '/for/love/editor', '/your-photos', '/one-umbrella/example'):
            self.assertFalse(pattern.match(page), page)
        for module in (visitor, growth):
            self.assertEqual(sum(row[0] == visitor.BESTPRESENT for row in module.SITES), 1)
        self.assertIn('return 404', visitor.restrict_gift_hosts(visitor.BESTPRESENT, ['location = /x {'])[1])

    def check(self, page, expected):
        for module, flags in INSTALLERS:
            for host in ('lawebs.co.il', 'www.lawebs.co.il'):
                found = re.search(rf'^(www\.)?lawebs\.co\.il:/({module.LAWEBS_UNTRACKED})(/|$)', f'{host}:{page}', flags)
                self.assertEqual(bool(found), expected, (module.__name__, host, page))

    def test_pages_that_promise_no_tracking_get_no_tag(self):
        for page in ('/bestpresent', '/bestpresent/', '/bestpresent/noa', '/bestpresent/g/token', '/bestpresent/create',
                     '/yomuledet/', '/ball-coaster/', '/desk/', '/alenu-crm/login', '/mila-tova-crm/',
                     '/easy-upload/s/example', '/life/', '/gameprototype/'):
            self.check(page, True)

    def test_the_game_is_measured_as_its_own_site(self):
        for address in ('/shay', '/kaid'):
            self.check(address + '/', False)
            for module, _ in INSTALLERS:
                rows = [row for row in module.SITES if row[0] == 'lawebs.co.il.conf']
                prefixes = [row[2] for row in rows]
                self.assertLess(prefixes.index(address), prefixes.index(''), module.__name__)
                self.assertEqual(rows[prefixes.index(address)][3], 'https://lawebs.co.il/shay/')

    def test_la_webs_keeps_its_own_tag(self):
        for page in ('/', '/work/koral/', '/bestpresents', '/best', '/lifestyle', '/kaid-project', '/cv/', '/Koralevents'):
            self.check(page, False)


if __name__ == '__main__':
    unittest.main()
