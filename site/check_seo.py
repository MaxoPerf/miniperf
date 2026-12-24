"""Manual pre-publication audit of the rendered MiniPerf site. Run with the build directory."""
from collections import defaultdict
from html.parser import HTMLParser
from pathlib import Path
import json
import sys
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser
from xml.etree import ElementTree

ORIGIN = 'https://miniperf.io/'


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.fields = defaultdict(list)
        self.links = set()
        self.images = []
        self.capture = ''
        self.moved = False
        self.feed(path.read_text())
        self.close()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == 'html':
            self.moved = 'data-moved' in a
        if tag in ('title', 'h1') or (tag == 'script' and a.get('type') == 'application/ld+json'):
            self.capture = tag
            self.fields[tag].append('')
        if tag == 'meta':
            self.fields[a.get('name') or a.get('property')].append(a.get('content', ''))
        if tag == 'link' and a.get('rel') == 'canonical':
            self.fields['canonical'].append(a.get('href'))
        if tag == 'a' and 'href' in a:
            self.links.add(a['href'])
        if tag == 'img':
            self.images.append(a)

    def handle_data(self, text):
        if self.capture:
            self.fields[self.capture][-1] += text

    def handle_endtag(self, tag):
        if self.capture == tag:
            self.capture = ''


def audit(root):
    errors = []

    def check(condition, message):
        if not condition:
            errors.append(message)

    robots = RobotFileParser()
    robots.parse((root / 'robots.txt').read_text().splitlines())
    check(robots.site_maps() == [ORIGIN+'sitemap.xml'], 'Missing production sitemap directive')
    urls = ElementTree.parse(root / 'sitemap.xml').findall('.//{*}loc')
    listed = {element.text for element in urls}
    check(len(listed) == len(urls) > 0, 'Empty or duplicate sitemap entries')
    pages = {}
    seen = {}
    forwards = {}
    for path in root.rglob('*.html'):
        relative = path.relative_to(root).as_posix()
        url = ORIGIN + relative.removesuffix('index.html') if path.name == 'index.html' else ORIGIN + relative
        page = Page(path)
        if page.moved:
            forwards[relative] = page
            check(url not in listed, f'Forwarding page in sitemap: {url}')
            continue
        fields = page.fields
        # The alternate homepage is a copy of /, the embedded Lab has no standalone article.
        canonical = ORIGIN if relative == 'signal/index.html' else url
        check(fields['canonical'] == [canonical], f'{relative} needs exactly one canonical for {canonical}')
        for script in fields['script']:
            json.loads(script)
        if relative == 'signal/index.html':
            continue
        if any('noindex' in value.lower() for value in fields['robots']):
            check(url not in listed, f'Non-indexable page in sitemap: {url}')
            continue
        pages[url] = {urljoin(url, link).split('#')[0] for link in page.links}
        for key in ('title', 'description', 'h1'):
            values = fields[key]
            if len(values) != 1 or not values[0].strip():
                errors.append(f'{relative} needs one nonempty {key}')
                continue
            if key == 'h1':
                continue
            value = ' '.join(values[0].casefold().split())
            other = seen.setdefault((key, value), relative)
            check(relative == other, f'Duplicate {key} on {relative} and {other}')
            check(fields['og:'+key] == values, f'Inconsistent social {key} on {relative}')
        if fields['title']:
            check(fields['title'][0].casefold().count('miniperf') == 1, f'Check brand in {relative} title')
        check(fields['og:url'] == [url], f'Social URL mismatch on {relative}')
        check(len(fields['og:image']) == 1, f'Missing share image on {relative}')
        for image in fields['og:image']:
            check(image.startswith(ORIGIN) and (root/image[len(ORIGIN):]).is_file(), f'Bad social image on {relative}')
        for image in page.images:
            check('alt' in image and image.get('width') and image.get('height'), f'{relative} lacks image alt or dimensions for {image.get("src")}')
    for relative, page in forwards.items():
        check(len(page.fields['canonical']) == 1 and page.fields['canonical'][0] in pages, f'{relative} needs the canonical of the page it leads to')
        check(page.links and all(urljoin(ORIGIN + relative, link).split('#')[0] in pages for link in page.links), f'{relative} must link straight to live pages')
    moved = {ORIGIN + relative for relative in forwards}
    for url, links in pages.items():
        check(not links & moved, f'{url} links to a page that moved: {sorted(links & moved)}')
    for path in root.rglob('*'):
        if path.is_file():
            url = ORIGIN + path.relative_to(root).as_posix()
            check(robots.can_fetch('Googlebot', url), f'Blocked resource or page: {url}')
    for url in sorted(listed ^ pages.keys()):
        errors.append(f'{"Unlisted page" if url in pages else "Unexpected sitemap URL"}: {url}')
    found = set()
    queue = [ORIGIN]
    while queue:
        url = queue.pop()
        if url in pages and url not in found:
            found.add(url)
            queue.extend(pages[url] - found)
    errors.extend('No crawlable path from home: '+url for url in sorted(pages.keys()-found))
    if errors:
        raise SystemExit('\n'.join(errors))
    print(f'{len(found)} indexable pages reachable from home. Metadata, images, robots and sitemap agree.')


if __name__ == '__main__':
    audit(Path(sys.argv[1]))
