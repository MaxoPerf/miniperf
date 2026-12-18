"""Public documentation navigation works before the deferred script loads."""
from contextlib import chdir
from pathlib import Path
import json
import re
import unittest

from jinja2 import Environment, FileSystemLoader, StrictUndefined

site = Path(__file__).parent
with chdir(site):
    from catalog import destinations, facets, groups, headings, version_targets


class Discovery(unittest.TestCase):
    template = Environment(loader=FileSystemLoader(site), autoescape=True,
                           undefined=StrictUndefined).get_template('docs.template')

    def page(self, path='docs.html', archives=(), **options):
        body, outline = headings('<h2 id="read-result">Read the result</h2>')
        active = next((d['title'] for d in destinations if d['href']==path), 'Guides')
        context = dict(title=active, lead='', desc='MiniPerf', body=body, path=path,
                       root='../' if '/' in path else '', outline=outline, groups=groups,
                       canonical='https://miniperf.io/'+path, indexable=True, row={},
                       active=active, destinations=destinations, menus={active:[]},
                       versions=version_targets('1.0', path, archives),
                       group='home', kind='Guide', catalog=[], entries=[], projects=[],
                       previous=None, next=None, markdown='', raw='', reference_section=None)
        return self.template.render(context | options)

    def test_static_menu_outline_and_build(self):
        for path, prefix in [('docs.html',''), ('library/guides.html','../')]:
            page = self.page(path)
            for item in destinations:
                self.assertIn(f'href="{prefix}{item["href"]}"', page)
            self.assertIn('aria-current="page"', page)
            self.assertIn('<summary class="navToggle"', page)
            self.assertIn('<summary>On this page</summary>', page)
            self.assertEqual(page.count('href="#read-result"'), 2)
            self.assertIn('Docs build 1.0', page)
            self.assertNotIn('<details class="version"', page)
            self.assertIn(f'<link rel="canonical" href="https://miniperf.io/{path}">', page)

    def test_home_and_lab_metadata_and_navigation(self):
        for file in ('index.html','signal/playground.html'):
            page = (site/file).read_text()
            path = '' if file == 'index.html' else file
            self.assertIn(f'<link rel="canonical" href="https://miniperf.io/{path}">',page)
            self.assertEqual(page.count('<h1 '),1)
            self.assertIn('<meta name="description"',page)
            self.assertIn('content="https://miniperf.io/assets/tours/hero.png"',page)
            if path:
                self.assertIn('content="noindex"',page)
                self.assertIn('miniperf run examples/performance/api-load/shop.yaml --frozen',page)
            else:
                for part in ('header','footer'):
                    region = page.split('<'+part+'>')[1].split('</'+part+'>')[0]
                    self.assertIn('href="docs.html">Get started',region)
                self.assertIn('href="#lab">Lab',page)
                data = json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>',page)[1])
                self.assertEqual((data['@type'],data['name'],data['url']),('WebSite','MiniPerf','https://miniperf.io/'))
                self.assertIn('href="library/guide-extending.html"',page)
                self.assertIn('src="assets/tours/hero.gif"',page)

    def test_published_versions_and_markdown_fallback(self):
        path = 'library/guide-start.html'
        archives = [dict(version='0.9',root='0.9/',paths=[path]),dict(version='0.8',root='0.8/',paths=[])]
        page = self.page(path, archives, markdown='guide-start.md')
        self.assertIn('<details class="version"', page)
        self.assertIn('href="../0.9/library/guide-start.html"', page)
        self.assertIn('href="../0.8/docs.html"', page)
        self.assertIn('0.8 docs home', page)
        self.assertIn('href="guide-start.md"', page)
        self.assertIn('data-md="guide-start.md"', page)
        self.assertIn('href="../library/">Browse the library', page)

    def test_projects_offer_unique_facet_options_and_real_links(self):
        project = dict(project='examples/api/first-run', group='data', title='Books',
                       href='library/books.html', source='examples/api/first-run/README.md',
                       kind='Guide', short='Books', **{k:['A & B'] for k in facets})
        other = dict(project, project='examples/api/other', href='library/other.html')
        page = self.page('library/examples.html', projects=[project,other], entries=[project,other])
        self.assertIn('data-project="examples/api/first-run"', page)
        self.assertIn('href="../library/books.html"', page)
        self.assertIn('2 projects', page)
        for key in facets:
            self.assertEqual(page.count(f'name="{key}" value="A &amp; B"'),1)
        self.assertNotIn('name="testType"', self.page())
