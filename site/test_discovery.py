"""Public documentation navigation works before the deferred script loads."""
from contextlib import chdir
from hashlib import sha256
from tempfile import TemporaryDirectory
from pathlib import Path
import json
import re
import unittest

from jinja2 import Environment, FileSystemLoader, StrictUndefined

site = Path(__file__).parent
with chdir(site):
    from catalog import destinations, facets, groups, headings, project_card, reference_terms, version_targets, write_markdown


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
                       previous=None, next=None, markdown='', raw='', section='', sections={}, old_sections=[])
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

    def test_supporting_file_opens_its_project_instead_of_its_own_topic(self):
        # Bug: the AI topic hid the current project under API.
        # Fix: mark the project as the current location and open its group without JS.
        project = dict(href='library/books.html', group='data', short='Books')
        ai = dict(href='library/agent.html', group='ai', short='Agent')
        page = self.page('library/browse.html', active='Examples', group='ai',
                         title='Browse · examples/api/journey/browse.yaml',
                         row=dict(projectHref=project['href'], supporting=True, project='examples/api/journey',
                                  title='Browse', source='examples/api/journey/browse.yaml'),
                         menus={'Examples':[ai, project]})
        self.assertIn('<h1>Browse</h1>', page)
        self.assertIn('examples/<wbr>api/<wbr>journey/<wbr>browse.yaml', page)
        rail = page.split('<nav aria-label="Examples">')[1].split('</nav>')[0]
        self.assertIn('<details open>\n<summary>API, data and flows</summary>', rail)
        self.assertEqual(rail.count('aria-current='), 1)
        self.assertIn('aria-current="location" href="../library/books.html"', rail)

    def test_examples_index_opens_its_topic_without_selecting_a_project(self):
        # Bug: the root README belongs to a topic but has no project.
        # Fix: open its own group and leave all project links unselected.
        projects = [dict(href='library/books.html', group='data', short='Books'),
                    dict(href='library/agent.html', group='ai', short='Agent')]
        page = self.page('library/examples-README.html', active='Examples', group='data',
                         row=dict(source='examples/README.md'), menus={'Examples':projects})
        rail = page.split('<nav aria-label="Examples">')[1].split('</nav>')[0]
        self.assertIn('<details open>\n<summary>API, data and flows</summary>', rail)
        self.assertEqual(rail.count('<details open>'), 1)
        self.assertNotIn('aria-current=', rail)

    def test_library_and_topics_have_their_own_location(self):
        # Bug: both the library and topic hubs advertised Guides as their parent.
        # Fix: the current page lives in the library navigation, outside the five sections.
        for path, group, current in [('library/index.html','home','../library/'),
                                     ('library/topic-cloud.html','cloud','../library/topic-cloud.html')]:
            page = self.page(path, active='Library', group=group, title=groups.get(group,'Developer library'))
            self.assertNotIn('aria-current', page.split('</header>')[0])
            rail = page.split('<div id="topics">')[1].split('</aside>')[0]
            self.assertEqual(rail.count('aria-current="page"'), 1)
            self.assertRegex(rail, r'<a (?=[^>]*aria-current="page")[^>]*href="'+re.escape(current)+'"')
            crumb = page.split('aria-label="Breadcrumb">')[1].split('</nav>')[0]
            self.assertNotIn('Guides', crumb)
            self.assertNotIn('href="'+current+'"', crumb)

    def test_project_files_are_searchable_without_becoming_cards_or_formats(self):
        # Bug: supporting files disappeared from search and README metadata added a Reference facet.
        # Fix: a single project owns all canonical and historical filenames and only runnable formats.
        readme = dict(project='examples/api/journey', group='data', title='Books', kind='Reference',
                      source='examples/api/journey/README.md', format='Reference', aliases=[],
                      href='library/books.html', short='Books')
        example = dict(kind='YAML', source='examples/api/journey/browse.yaml',
                       aliases=['examples/journey/browse.yaml'], format='Journey YAML')
        fragment = dict(kind='YAML', source='examples/api/journey/fragment.yaml', aliases=[],
                        format='Fragment', entrypoint=example['source'])
        landing, card = project_card([readme, example, fragment])
        self.assertIs(landing, readme)
        self.assertEqual(card['format'], ['Journey YAML'])
        page = self.page('library/examples.html', projects=[card], entries=[card])
        self.assertEqual(page.count('data-project='), 1)
        terms = re.search(r'data-terms="([^"]*)"', page)[1].split()
        self.assertIn('Journey YAML', ' '.join(terms))
        self.assertNotIn('Reference', terms)
        for term in (example['source'], example['aliases'][0], 'browse.yaml', fragment['source']):
            self.assertIn(term, card['aliases'])
            self.assertIn(term, terms)

    def test_reference_filter_includes_aliases(self):
        # Bug: the page filter ignored spellings available in global search.
        # Fix: expose article and direct field aliases to the same filter.
        terms = reference_terms('Use `assertJsonpath` and `--json`.',
                                [dict(title='assertJsonpath', aliases=['assert-jsonpath'])])
        row = dict(href='library/ref-journey.html', group='data', title='Journey',
                   source='reference/journey', kind='Lookup', aliases=['Journey YAML'], terms=terms)
        page = self.page('library/index.html', active='Library', entries=[row])
        value = re.search(r'data-terms="([^"]*)"', page)[1]
        for term in ('assertJsonpath','assert-jsonpath','--json','Journey YAML'):
            self.assertIn(term, value)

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
                self.assertIn('href="#lab">Try the Lab',page)
                # Search engines and readers without scripts get every kind of test.
                self.assertIn('AI intent-driven API, browser and load tests.</i>',page)
                self.assertNotIn('Recording: 25 users',page)
                self.assertNotIn('Run these tests from your terminal',page)
                self.assertNotIn('checkout-server.mjs',page)
                self.assertNotIn('AI_API_KEY',page)
                data = json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>',page)[1])
                self.assertEqual((data['@type'],data['name'],data['url']),('WebSite','MiniPerf','https://miniperf.io/'))
                self.assertIn('href="library/guide-extending.html"',page)
                self.assertIn('src="assets/tours/hero.gif"',page)

    def test_tag_manager_in_all_miniperf_templates(self):
        for page, root in [((site/'index.html').read_text(), ''), (self.page(), ''),
                           ((site/'signal/playground.html').read_text(), '../'),
                           (self.page('library/index.html'), '../')]:
            self.assertEqual(page.split('</head>')[0].count(f'src="{root}assets/tag-manager.js"'),1)

    def test_one_mark_and_independent_home_and_maxoperf_links(self):
        logo = 'assets/miniperf.svg'
        self.assertIn('site/'+logo, (site.parent/'README.md').read_text())
        self.assertTrue((site/logo).is_file())
        for page, root in [((site/'index.html').read_text(), ''), (self.page(), ''),
                           (self.page('library/index.html'), '../')]:
            self.assertIn(f'rel="icon" type="image/svg+xml" href="{root}{logo}"',page)
            for tag in ('header','footer'):
                region = page.split('<'+tag+'>')[1].split('</'+tag+'>')[0]
                self.assertIn(f'src="{root}{logo}"',region)
                self.assertIn('href="https://maxoperf.com/">by MaxoPerf</a>',region)
                self.assertIn('href="https://maxoperf.com/">MaxoPerf',region)
                if tag == 'header':
                    self.assertIn('>Home</a>',region)
                    self.assertNotIn('>Lab</a>',region)

    def test_published_versions_and_markdown_fallback(self):
        path = 'library/guide-start.html'
        archives = [dict(version='0.9',root='0.9/',paths=[path]),dict(version='0.8',root='0.8/',paths=[])]
        # Bug: a substituted text response could be copied as the article.
        # Fix: bind the copy button to the exact final Markdown bytes, including generated links.
        text = '# Café\n\n## Project files\n\n- [Books](books.html)\n'
        with TemporaryDirectory() as folder:
            output = Path(folder)/'guide-start.md'
            digest = write_markdown(output, text)
            self.assertEqual(output.read_bytes(), text.encode('utf-8'))
            self.assertEqual(digest, sha256(output.read_bytes()).hexdigest())
        page = self.page(path, archives, markdown='guide-start.md', markdown_hash=digest)
        self.assertIn(f'data-md-sha256="{digest}"', page)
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
